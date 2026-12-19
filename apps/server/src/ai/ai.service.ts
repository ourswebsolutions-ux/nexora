import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import {
  AI_MODELS,
  aiModel,
  DEFAULT_MODEL,
  estimateCost,
  integrationDef,
  modelPrice,
  PRICES_CHECKED_ON,
  AiProvider,
  type AiProviders,
  type AiPurpose,
  type AiUsageReport,
  type DateRange,
  type EndpointId
} from '@nexora/shared'
import type { Logger } from 'pino'
import type { z } from 'zod'
import { addDays, localParts, safeZone, zonedTime } from '../automations/time'
import { LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { CredentialsService } from '../integrations/credentials.service'
import { IntegrationLogService } from '../integrations/integration-log.service'
import type { FetchLike } from '../integrations/provider-http'
import { SettingsService } from '../settings/settings.service'
import { ClaudeAdapter } from './providers/claude'
import { GeminiAdapter } from './providers/gemini'
import { OpenAiAdapter } from './providers/openai'
import { AiError, type AiAdapter, type AiTokens } from './providers/types'
import { parseAnswer, providerSchema } from './schema'

/** Why the AI can't be used right now, in plain language. Not a provider failure. */
export class AiUnavailable extends Error {
  constructor(
    readonly reason: 'not_connected' | 'daily_limit' | 'budget',
    readonly userMessage: string
  ) {
    super(userMessage)
    this.name = 'AiUnavailable'
  }
}

export interface AiTask<T> {
  businessId: string
  purpose: AiPurpose
  /** reply: the model for customer replies · analysis: the model for the assistant, insights and reports. */
  role: 'reply' | 'analysis'
  system: string
  prompt: string
  schemaName: string
  schema: z.ZodType<T>
  maxOutputTokens?: number
}

export interface AiAnswer<T> {
  data: T
  provider: AiProvider
  providerName: string
  model: string
  fallback: boolean
}

interface ProviderRow {
  provider: AiProvider
  status: string
  enabled: boolean
  settings: Record<string, string>
  meta: { models?: string[] }
  lastError: string | null
}

const PURPOSE: Record<AiPurpose, string> = {
  support_reply: 'Customer replies',
  support_test: 'Test replies',
  assistant: 'Your assistant',
  insights: 'Insights',
  report: 'Reports',
  ad_copy: 'Ad text',
  address: 'Reading addresses',
  check: 'Connection checks'
}
const AI_DEPENDENTS: EndpointId[] = ['ai.usage', 'ai.providers']

/** The plain-language reason of any AI failure, for screens and notifications. */
export function aiFailureText(e: unknown): string {
  if (e instanceof AiUnavailable || e instanceof AiError) return e.userMessage
  return 'The AI didn’t answer. Try again in a minute.'
}

/**
 * The only way NEXORA uses AI. It picks the owner's provider and model, enforces their limits,
 * makes the call, checks that the answer has the expected shape, and records tokens, estimated
 * cost, duration and errors. The other provider is only tried when the owner allowed it. Keys are
 * read here, sent to their own provider and nowhere else.
 */
@Injectable()
export class AiService {
  /** Replaced by tests. */
  fetchImpl: FetchLike | undefined

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  private adapter(p: AiProvider): AiAdapter {
    const f: FetchLike | undefined = this.fetchImpl ? (url, init) => this.fetchImpl!(url, init) : undefined
    return p === 'openai' ? new OpenAiAdapter(f) : p === 'claude' ? new ClaudeAdapter(f) : new GeminiAdapter(f)
  }

  private async rows(businessId: string): Promise<ProviderRow[]> {
    const rows = await this.db.integration.findMany({ where: { businessId, kind: { in: [...AiProvider.options] } }, orderBy: { createdAt: 'asc' } })
    return rows.map((r) => ({ provider: r.kind as AiProvider, status: r.status, enabled: r.enabled, settings: (r.settings ?? {}) as Record<string, string>, meta: (r.meta ?? {}) as ProviderRow['meta'], lastError: r.lastError }))
  }

  /** The providers to try, in order. One entry unless the owner switched the fallback on. */
  private async route(businessId: string): Promise<ProviderRow[]> {
    const { provider } = await this.settings.get(businessId, 'ai.support')
    const usable = (await this.rows(businessId)).filter((r) => r.status === 'connected' && r.enabled)
    // A preferred provider that stopped working is not silently replaced: that needs the fallback switch.
    const first = provider.primary ? usable.find((r) => r.provider === provider.primary) : usable[0]
    const others = provider.fallback ? usable.filter((r) => r !== first) : []
    return first ? [first, ...others] : others
  }

  /** Null when the AI can be used now, otherwise why not. Costs nothing. */
  async unavailable(businessId: string): Promise<AiUnavailable | null> {
    if (!(await this.route(businessId)).length) {
      const { provider } = await this.settings.get(businessId, 'ai.support')
      return new AiUnavailable('not_connected', provider.primary ? `${integrationDef(provider.primary).name} isn’t connected. Check it in Integrations, or choose another provider in AI settings.` : 'No AI provider is connected. Connect OpenAI, Google Gemini or Anthropic Claude in Integrations.')
    }
    const s = await this.settings.get(businessId, 'ai.support')
    const used = await this.used(businessId)
    if (used.requestsToday >= s.limits.requestsPerDay) return new AiUnavailable('daily_limit', `The AI reached your limit of ${s.limits.requestsPerDay} requests a day. You can raise it in AI settings.`)
    if (s.limits.monthlyBudgetUsd !== null && used.spentThisMonthUsd >= s.limits.monthlyBudgetUsd) return new AiUnavailable('budget', `The AI reached your monthly budget of $${s.limits.monthlyBudgetUsd}. You can raise it in AI settings.`)
    return null
  }

  private async used(businessId: string): Promise<{ requestsToday: number; spentThisMonthUsd: number }> {
    const tz = await this.zone(businessId)
    const today = localParts(tz).date
    const [requestsToday, month] = await Promise.all([
      this.db.aiUsage.count({ where: { businessId, purpose: { not: 'check' }, createdAt: { gte: zonedTime(tz, today, '00:00') } } }),
      this.db.aiUsage.aggregate({ where: { businessId, createdAt: { gte: zonedTime(tz, `${today.slice(0, 7)}-01`, '00:00') } }, _sum: { costUsd: true } })
    ])
    return { requestsToday, spentThisMonthUsd: round4(Number(month._sum.costUsd ?? 0)) }
  }

  private async zone(businessId: string): Promise<string> {
    return safeZone((await this.db.business.findUniqueOrThrow({ where: { id: businessId }, select: { timezone: true } })).timezone)
  }

  modelFor(settings: Record<string, string>, provider: AiProvider, role: AiTask<unknown>['role']): string {
    const reply = settings.model || DEFAULT_MODEL[provider]
    return role === 'reply' ? reply : settings.analysisModel || reply
  }

  async run<T>(task: AiTask<T>): Promise<AiAnswer<T>> {
    const blocked = await this.unavailable(task.businessId)
    if (blocked) throw blocked
    const route = await this.route(task.businessId)
    let failure: unknown = null
    for (const [i, row] of route.entries()) {
      try {
        return await this.ask(task, row, i > 0)
      } catch (e) {
        failure = e
        if (!(e instanceof AiError)) throw e
        // A refusal is about the question, not the provider: another one isn't asked the same thing.
        if (e.kind === 'refused') throw e
      }
    }
    throw failure
  }

  private async ask<T>(task: AiTask<T>, row: ProviderRow, fallback: boolean): Promise<AiAnswer<T>> {
    const adapter = this.adapter(row.provider)
    const model = this.modelFor(row.settings, row.provider, task.role)
    const apiKey = (await this.credentials.reveal(task.businessId, row.provider)).apiKey
    if (!apiKey) throw new AiError('auth', `${adapter.name} has no saved API key. Add it in Integrations.`)
    const schema = providerSchema(task.schema)
    // One more try when the answer doesn't have the requested shape; it is recorded and paid for like any request.
    for (let attempt = 1; ; attempt++) {
      const started = Date.now()
      const record = (tokens: AiTokens | null, error: AiError | null) => this.record(task, row.provider, model, tokens, Date.now() - started, fallback, error)
      let result
      try {
        result = await adapter.generate({
          apiKey,
          model,
          system: task.system,
          prompt: task.prompt,
          schemaName: task.schemaName,
          schema,
          maxOutputTokens: task.maxOutputTokens ?? 6000,
          effort: aiModel(model)?.effort[task.role] ?? null
        })
      } catch (e) {
        const err = e instanceof AiError ? e : new AiError('unavailable', `${adapter.name} didn’t answer properly.`, null, null, String(e))
        await record(err.tokens, err)
        await this.noteProblem(task.businessId, row, err)
        throw err
      }
      const data = parseAnswer(task.schema, result.text)
      // The provider's own fallback may have answered with another model: cost it at that model's price.
      const served = result.model ?? model
      if (data !== null) {
        await this.record(task, row.provider, served, result.tokens, Date.now() - started, fallback, null)
        if (row.lastError) await this.clearProblem(task.businessId, row.provider)
        return { data, provider: row.provider, providerName: adapter.name, model: served, fallback }
      }
      const bad = new AiError('invalid', `${adapter.name} sent an answer NEXORA couldn’t read.`, 200, result.tokens)
      await this.record(task, row.provider, served, result.tokens, Date.now() - started, fallback, bad)
      if (attempt >= 2) throw bad
    }
  }

  private async record(task: Pick<AiTask<unknown>, 'businessId' | 'purpose'>, provider: AiProvider, model: string, tokens: AiTokens | null, latencyMs: number, fallback: boolean, error: AiError | null): Promise<void> {
    const t = tokens ?? { input: 0, output: 0, cached: 0 }
    const used = t.input + t.output > 0
    const cost = used ? estimateCost(model, t, new Date().toISOString().slice(0, 10)) : error ? 0 : null
    try {
      await this.db.aiUsage.create({
        data: {
          businessId: task.businessId,
          provider,
          model: model.slice(0, 64),
          purpose: task.purpose,
          inputTokens: t.input,
          outputTokens: t.output,
          cachedTokens: t.cached,
          costUsd: cost === null ? null : cost.toFixed(6),
          ok: !error,
          errorKind: error?.kind ?? null,
          error: error?.userMessage.slice(0, 300) ?? null,
          latencyMs,
          fallback
        }
      })
    } catch (err) {
      this.log.error({ err }, 'could not record AI usage')
    }
    if (error) this.log.warn({ provider, model, purpose: task.purpose, kind: error.kind, status: error.httpStatus, detail: error.detail }, 'AI request failed')
    void this.logs.record(task.businessId, provider, { action: 'ai.request', ok: !error, httpStatus: error?.httpStatus ?? 200, durationMs: latencyMs, message: error ? error.userMessage : PURPOSE[task.purpose] })
    void this.events.publish(task.businessId, 'ai.usage', AI_DEPENDENTS).catch(() => undefined)
  }

  /** A refused key disconnects the provider (the owner is told by the connection alert); an empty account shows as a warning. */
  private async noteProblem(businessId: string, row: ProviderRow, e: AiError): Promise<void> {
    if (e.kind !== 'auth' && e.kind !== 'quota' && e.kind !== 'model') return
    await this.db.integration.updateMany({ where: { businessId, kind: row.provider }, data: { lastError: e.userMessage, ...(e.kind === 'auth' ? { status: 'error' as const } : {}) } })
    await this.events.publish(businessId, 'integration.changed', ['integrations.list', 'ai.providers', 'automations.list'])
  }

  private async clearProblem(businessId: string, provider: AiProvider): Promise<void> {
    await this.db.integration.updateMany({ where: { businessId, kind: provider }, data: { lastError: null } })
    await this.events.publish(businessId, 'integration.changed', ['integrations.list', 'ai.providers'])
  }

  /* ------------------------------------------------------- checking a key ---- */

  /** Checks a saved key by listing its models (free), and remembers which ones it can use. */
  async check(businessId: string, provider: AiProvider): Promise<{ ok: boolean; message: string }> {
    const adapter = this.adapter(provider)
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: provider } } })
    if (!row) return { ok: false, message: `Connect ${adapter.name} first.` }
    const started = Date.now()
    const apiKey = (await this.credentials.reveal(businessId, provider)).apiKey ?? ''
    try {
      const models = (await adapter.listModels(apiKey)).sort()
      const settings = (row.settings ?? {}) as Record<string, string>
      const chosen = [...new Set([this.modelFor(settings, provider, 'reply'), this.modelFor(settings, provider, 'analysis')])]
      const missing = models.length ? chosen.filter((m) => !models.includes(m)) : []
      const problem = missing.length ? `This key can’t use ${missing.join(' or ')}. Choose another model in AI settings.` : null
      await this.db.integration.update({
        where: { id: row.id },
        data: { status: 'connected', account: chosen[0], lastError: problem, checkedAt: new Date(), lastSyncAt: new Date(), meta: { ...((row.meta ?? {}) as object), models } as Prisma.InputJsonValue }
      })
      void this.logs.record(businessId, provider, { action: 'ai.check', ok: true, httpStatus: 200, durationMs: Date.now() - started, message: `${models.length} text models available` })
      return problem ? { ok: false, message: `${adapter.name} accepted the key, but: ${problem}` } : { ok: true, message: `${adapter.name} accepted the key.` }
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError('unavailable', `${adapter.name} didn’t answer properly.`)
      // A temporary problem doesn't undo an earlier successful check.
      const status = err.retryable && row.checkedAt ? row.status : 'error'
      await this.db.integration.update({ where: { id: row.id }, data: { status, lastError: err.userMessage } })
      void this.logs.record(businessId, provider, { action: 'ai.check', ok: false, httpStatus: err.httpStatus, durationMs: Date.now() - started, message: err.userMessage })
      return { ok: false, message: err.userMessage }
    } finally {
      await this.events.publish(businessId, 'integration.changed', ['integrations.list', 'ai.providers', 'automations.list'])
    }
  }

  /* ---------------------------------------------------- providers & models ---- */

  async providers(businessId: string): Promise<AiProviders> {
    const rows = new Map((await this.rows(businessId)).map((r) => [r.provider, r]))
    const today = new Date().toISOString().slice(0, 10)
    return {
      pricesCheckedOn: PRICES_CHECKED_ON,
      providers: AiProvider.options.map((kind) => {
        const r = rows.get(kind)
        const settings = r?.settings ?? {}
        const listed = r?.meta.models ?? []
        const known = AI_MODELS.filter((m) => m.provider === kind && (!listed.length || listed.includes(m.id)))
        const model = this.modelFor(settings, kind, 'reply')
        const analysisModel = this.modelFor(settings, kind, 'analysis')
        const other = [...new Set([...listed, model, analysisModel])].filter((id) => !known.some((m) => m.id === id))
        return {
          kind,
          name: integrationDef(kind).name,
          status: r?.status === undefined ? ('disconnected' as const) : (r.status as 'connected'),
          enabled: r?.enabled ?? false,
          lastError: r?.lastError ?? null,
          model,
          analysisModel,
          models: [
            ...known.map((m) => {
              const p = modelPrice(m.id, today)
              return { id: m.id, label: m.label, note: m.note, tier: m.tier, inputUsd: p?.input ?? null, outputUsd: p?.output ?? null }
            }),
            ...other.map((id) => ({ id, label: aiModel(id)?.label ?? id, note: listed.length && !listed.includes(id) ? 'Not available to your key.' : 'NEXORA has no price for this model, so its cost isn’t estimated.', tier: 'other' as const, inputUsd: null, outputUsd: null }))
          ]
        }
      })
    }
  }

  async setModel(businessId: string, input: { kind: AiProvider; model: string; analysisModel: string }): Promise<AiProviders> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: input.kind } } })
    const settings = { ...((row?.settings ?? {}) as Record<string, string>), model: input.model, analysisModel: input.analysisModel }
    // Chosen before connecting: kept, so the key only has to be added.
    await this.db.integration.upsert({
      where: { businessId_kind: { businessId, kind: input.kind } },
      create: { businessId, kind: input.kind, status: 'disconnected', enabled: false, settings },
      update: { settings, lastError: null, ...(row?.status === 'connected' ? { account: input.model } : {}) }
    })
    await this.events.publish(businessId, 'integration.changed', ['integrations.list', 'ai.providers'])
    return this.providers(businessId)
  }

  /* ----------------------------------------------------------------- usage ---- */

  async usage(businessId: string, range: DateRange): Promise<AiUsageReport> {
    const tz = await this.zone(businessId)
    const where: Prisma.AiUsageWhereInput = { businessId, createdAt: { gte: zonedTime(tz, range.from, '00:00'), lt: zonedTime(tz, addDays(range.to, 1), '00:00') } }
    const [rows, recent, limits, used] = await Promise.all([
      this.db.aiUsage.findMany({ where, select: { provider: true, model: true, purpose: true, inputTokens: true, outputTokens: true, costUsd: true, ok: true, createdAt: true } }),
      this.db.aiUsage.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.settings.get(businessId, 'ai.support').then((s) => s.limits),
      this.used(businessId)
    ])
    const group = (key: (r: (typeof rows)[number]) => [string, string]) => {
      const m = new Map<string, { key: string; label: string; requests: number; tokens: number; costUsd: number }>()
      for (const r of rows) {
        const [k, label] = key(r)
        const g = m.get(k) ?? { key: k, label, requests: 0, tokens: 0, costUsd: 0 }
        g.requests++
        g.tokens += r.inputTokens + r.outputTokens
        g.costUsd += Number(r.costUsd ?? 0)
        m.set(k, g)
      }
      return [...m.values()].map((g) => ({ ...g, costUsd: round4(g.costUsd) })).sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests)
    }
    const days = new Map<string, { requests: number; costUsd: number }>()
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) days.set(d, { requests: 0, costUsd: 0 })
    for (const r of rows) {
      const d = days.get(localParts(tz, r.createdAt).date)
      if (!d) continue
      d.requests++
      d.costUsd += Number(r.costUsd ?? 0)
    }
    return {
      range,
      totals: {
        requests: rows.length,
        failed: rows.filter((r) => !r.ok).length,
        inputTokens: rows.reduce((s, r) => s + r.inputTokens, 0),
        outputTokens: rows.reduce((s, r) => s + r.outputTokens, 0),
        costUsd: round4(rows.reduce((s, r) => s + Number(r.costUsd ?? 0), 0)),
        unpriced: rows.filter((r) => r.costUsd === null).length
      },
      limits: { requestsToday: used.requestsToday, requestsPerDay: limits.requestsPerDay, spentThisMonthUsd: used.spentThisMonthUsd, monthlyBudgetUsd: limits.monthlyBudgetUsd },
      series: [...days].map(([date, d]) => ({ date, requests: d.requests, costUsd: round4(d.costUsd) })),
      byPurpose: group((r) => [r.purpose, PURPOSE[r.purpose as AiPurpose] ?? r.purpose]),
      byModel: group((r) => [`${r.provider}/${r.model}`, aiModel(r.model)?.label ?? r.model]),
      recent: recent.map((r) => ({
        id: r.id,
        at: r.createdAt.toISOString(),
        provider: r.provider as AiProvider,
        model: r.model,
        purpose: r.purpose as AiPurpose,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd: r.costUsd === null ? null : Number(r.costUsd),
        latencyMs: r.latencyMs,
        ok: r.ok,
        error: r.error,
        fallback: r.fallback
      }))
    }
  }
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000
