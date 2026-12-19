import { Controller, Inject, Req } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import { AUTOMATIONS, automationDef, integrationDef, missingRequirements, type AutomationDefinition, type AutomationState, type IntegrationKind } from '@nexora/shared'
import type { Request } from 'express'
import type { Logger } from 'pino'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { conflict, invalid, notFound } from '../core/errors'
import { LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { IntegrationsService } from '../integrations/integrations.service'
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue'
import { SettingsService } from '../settings/settings.service'
import { AUTOMATION_SCREENS, AutomationEngine } from './engine.service'
import { RUN_INCLUDE, toRunApi } from './runs'
import { configOf, isOn, type ConfigValue } from './state'

/**
 * The Automations screen: switches, settings, pause/resume, test, history and the overview.
 * Every automation that contacts customers or spends money starts OFF until the owner switches it
 * on: connecting an integration never starts messaging customers by itself.
 */
@Controller()
export class AutomationsController {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(IntegrationsService) private readonly integrations: IntegrationsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AutomationEngine) private readonly engine: AutomationEngine,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  private async state(businessId: string, def: AutomationDefinition): Promise<AutomationState> {
    const [row, last, scheduled] = await Promise.all([
      this.db.automationSetting.findUnique({ where: { businessId_key: { businessId, key: def.key } } }),
      this.db.automationRun.findFirst({ where: { businessId, key: def.key, status: { in: ['succeeded', 'failed'] } }, orderBy: { createdAt: 'desc' } }),
      this.db.automationStep.count({ where: { businessId, status: 'pending', run: { key: def.key } } })
    ])
    return toState(def, row, last, scheduled)
  }

  @Endpoint('automations.list')
  async list(@Ctx() ctx: AuthContext): Promise<Out<'automations.list'>> {
    const [rows, lastRuns, waiting] = await Promise.all([
      this.db.automationSetting.findMany({ where: { businessId: ctx.businessId } }),
      this.db.automationRun.findMany({
        where: { businessId: ctx.businessId, status: { in: ['succeeded', 'failed'] } },
        orderBy: { createdAt: 'desc' },
        distinct: ['key'],
        select: { key: true, status: true, createdAt: true }
      }),
      this.db.automationRun.findMany({ where: { businessId: ctx.businessId, status: 'pending', workflowId: null }, select: { key: true, _count: { select: { steps: { where: { status: 'pending' } } } } } })
    ])
    const byKey = new Map(rows.map((r) => [r.key, r]))
    const lastByKey = new Map(lastRuns.map((r) => [r.key, r]))
    const scheduled = new Map<string, number>()
    for (const w of waiting) scheduled.set(w.key, (scheduled.get(w.key) ?? 0) + w._count.steps)
    return AUTOMATIONS.map((def) => toState(def, byKey.get(def.key), lastByKey.get(def.key), scheduled.get(def.key) ?? 0))
  }

  @Requires('automations:manage')
  @Endpoint('automations.setEnabled')
  async setEnabled(@Ctx() ctx: AuthContext, @Input() input: In<'automations.setEnabled'>, @Req() req: Request): Promise<Out<'automations.setEnabled'>> {
    const def = automationDef(input.key)
    if (!def) throw notFound('automation')
    if (input.enabled) {
      const missing = missingRequirements(def, await this.integrations.connectedSet(ctx.businessId))
      if (missing.length) throw conflict(`Connect ${missing.map((group) => group.map((k) => integrationDef(k).name).join(' or ')).join(' and ')} first.`)
    }
    await this.db.automationSetting.upsert({
      where: { businessId_key: { businessId: ctx.businessId, key: def.key } },
      create: { businessId: ctx.businessId, key: def.key, enabled: input.enabled, config: {} },
      update: { enabled: input.enabled }
    })
    // Switched off: anything it planned (reminders, delayed messages) is cancelled, never sent later.
    const cancelled = input.enabled ? 0 : await this.engine.cancelSteps({ businessId: ctx.businessId, key: def.key, workflowId: null }, 'Switched off before it ran.')
    await this.audit.record({ action: input.enabled ? 'automation.enabled' : 'automation.disabled', businessId: ctx.businessId, userId: ctx.userId, target: def.key, meta: cancelled ? { cancelledRuns: cancelled } : undefined, req })
    await this.events.publish(ctx.businessId, 'automation.changed', AUTOMATION_SCREENS)
    return this.state(ctx.businessId, def)
  }

  @Requires('automations:manage')
  @Endpoint('automations.setPaused')
  async setPaused(@Ctx() ctx: AuthContext, @Input() input: In<'automations.setPaused'>, @Req() req: Request): Promise<Out<'automations.setPaused'>> {
    const def = automationDef(input.key)
    if (!def) throw notFound('automation')
    const row = await this.db.automationSetting.findUnique({ where: { businessId_key: { businessId: ctx.businessId, key: def.key } } })
    if (!isOn(def, row)) throw conflict('Switch it on first.')
    await this.db.automationSetting.upsert({
      where: { businessId_key: { businessId: ctx.businessId, key: def.key } },
      create: { businessId: ctx.businessId, key: def.key, enabled: true, config: {}, pausedAt: input.paused ? new Date() : null },
      update: { pausedAt: input.paused ? (row?.pausedAt ?? new Date()) : null }
    })
    if (!input.paused) await this.resumeSteps()
    await this.audit.record({ action: input.paused ? 'automation.paused' : 'automation.resumed', businessId: ctx.businessId, userId: ctx.userId, target: def.key, req })
    await this.events.publish(ctx.businessId, 'automation.changed', AUTOMATION_SCREENS)
    return this.state(ctx.businessId, def)
  }

  /** Steps that waited during a pause are queued now (or by the worker's next tick, within a minute). */
  private async resumeSteps(): Promise<void> {
    try {
      await this.engine.queueDue()
    } catch (err) {
      this.log.debug({ err: String(err) }, 'resumed steps will be queued by the worker tick')
    }
  }

  @Requires('automations:manage')
  @Endpoint('automations.updateConfig')
  async updateConfig(@Ctx() ctx: AuthContext, @Input() input: In<'automations.updateConfig'>, @Req() req: Request): Promise<Out<'automations.updateConfig'>> {
    const def = automationDef(input.key)
    if (!def) throw notFound('automation')
    const fields = new Map(def.config.map((f) => [f.key, f]))
    const connected = await this.integrations.connectedSet(ctx.businessId)
    const clean: Record<string, ConfigValue> = {}
    for (const [key, v] of Object.entries(input.config)) {
      const f = fields.get(key)
      if (!f) throw invalid('This setting doesn’t belong to this automation.')
      if (f.type === 'number') {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < f.min || v > f.max) throw invalid(`${f.label} must be between ${f.min} and ${f.max}.`)
      } else if (f.type === 'select') {
        if (typeof v !== 'string' || !f.options.some((o) => o.value === v)) throw invalid(`Choose one of the options for ${f.label}.`)
      } else if (f.type === 'whatsapp_provider') {
        if (v !== 'default' && (v !== 'wa_baileys' && v !== 'wa_cloud')) throw invalid('Choose a WhatsApp connection.')
        if (v !== 'default' && !connected.has(v)) throw invalid('That WhatsApp connection isn’t connected.')
      }
      clean[key] = v
    }
    const row = await this.db.automationSetting.findUnique({ where: { businessId_key: { businessId: ctx.businessId, key: def.key } } })
    const config = { ...((row?.config ?? {}) as Record<string, ConfigValue>), ...clean } as Prisma.InputJsonValue
    await this.db.automationSetting.upsert({
      where: { businessId_key: { businessId: ctx.businessId, key: def.key } },
      // Keeps the current on/off state (an automation that starts on stays on).
      create: { businessId: ctx.businessId, key: def.key, enabled: isOn(def, null), config },
      update: { config }
    })
    await this.audit.record({ action: 'automation.configured', businessId: ctx.businessId, userId: ctx.userId, target: def.key, meta: clean, req })
    await this.events.publish(ctx.businessId, 'automation.changed', ['automations.list'])
    return this.state(ctx.businessId, def)
  }

  @Requires('automations:manage')
  @Endpoint('automations.test')
  async test(@Ctx() ctx: AuthContext, @Input() input: In<'automations.test'>): Promise<Out<'automations.test'>> {
    if (!automationDef(input.key)) throw notFound('automation')
    return this.engine.testAutomation(ctx.businessId, input.key)
  }

  @Endpoint('automations.runs')
  async runs(@Ctx() ctx: AuthContext, @Input() q: In<'automations.runs'>): Promise<Out<'automations.runs'>> {
    const where: Prisma.AutomationRunWhereInput = {
      businessId: ctx.businessId,
      status: q.status === 'failed' ? 'failed' : q.status === 'scheduled' ? 'pending' : { not: 'running' },
      ...(q.key ? { key: q.key } : {})
    }
    const [items, total] = await Promise.all([
      this.db.automationRun.findMany({ where, include: RUN_INCLUDE, orderBy: q.status === 'scheduled' ? { nextStepAt: 'asc' } : { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.db.automationRun.count({ where })
    ])
    return { items: items.map((r) => toRunApi(r)), total, page: q.page, pageSize: q.pageSize }
  }

  @Requires('automations:manage')
  @Endpoint('automations.retryRun')
  async retryRun(@Ctx() ctx: AuthContext, @Input() input: In<'automations.retryRun'>, @Req() req: Request): Promise<Out<'automations.retryRun'>> {
    await this.engine.retryRun(ctx.businessId, input.id)
    await this.audit.record({ action: 'automation.run_retried', businessId: ctx.businessId, userId: ctx.userId, target: input.id, req })
    return toRunApi(await this.db.automationRun.findUniqueOrThrow({ where: { id: input.id }, include: RUN_INCLUDE }))
  }

  @Requires('automations:manage')
  @Endpoint('automations.stopRun')
  async stopRun(@Ctx() ctx: AuthContext, @Input() input: In<'automations.stopRun'>, @Req() req: Request): Promise<Out<'automations.stopRun'>> {
    await this.engine.stopRun(ctx.businessId, input.id)
    await this.audit.record({ action: 'automation.run_stopped', businessId: ctx.businessId, userId: ctx.userId, target: input.id, req })
    return toRunApi(await this.db.automationRun.findUniqueOrThrow({ where: { id: input.id }, include: RUN_INCLUDE }))
  }

  @Endpoint('automations.settings')
  automationSettings(@Ctx() ctx: AuthContext): Promise<Out<'automations.settings'>> {
    return this.settings.get(ctx.businessId, 'automations.settings')
  }

  @Requires('automations:manage')
  @Endpoint('automations.updateSettings')
  async updateSettings(@Ctx() ctx: AuthContext, @Input() input: In<'automations.updateSettings'>, @Req() req: Request): Promise<Out<'automations.updateSettings'>> {
    const saved = await this.settings.set(ctx.businessId, 'automations.settings', { businessHours: { ...input.businessHours, days: [...new Set(input.businessHours.days)].sort((a, b) => a - b) } })
    await this.audit.record({ action: 'automations.settings_updated', businessId: ctx.businessId, userId: ctx.userId, meta: saved, req })
    return saved
  }

  /** Real counts only: what is on, what ran in the last day, what waits, what is broken. */
  @Endpoint('automations.overview')
  async overview(@Ctx() ctx: AuthContext): Promise<Out<'automations.overview'>> {
    const businessId = ctx.businessId
    const since = new Date(Date.now() - 86_400_000)
    const [rows, connected, workflows, byStatus, scheduled, failures, hb, broken] = await Promise.all([
      this.db.automationSetting.findMany({ where: { businessId } }),
      this.integrations.connectedSet(businessId),
      this.db.workflow.findMany({ where: { businessId }, select: { enabled: true, pausedAt: true } }),
      this.db.automationRun.groupBy({ by: ['status'], where: { businessId, finishedAt: { gte: since } }, _count: true }),
      this.db.automationStep.count({ where: { businessId, status: 'pending' } }),
      this.db.automationRun.findMany({ where: { businessId, status: 'failed', finishedAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }, include: RUN_INCLUDE, orderBy: { finishedAt: 'desc' }, take: 5 }),
      this.db.systemSetting.findUnique({ where: { key: 'worker.heartbeat' } }),
      this.db.integration.findMany({ where: { businessId, status: 'error', enabled: true }, select: { kind: true, lastError: true } })
    ])
    const byKey = new Map(rows.map((r) => [r.key, r]))
    const automations = { on: 0, paused: 0, blocked: 0 }
    const problems: Out<'automations.overview'>['problems'] = broken.map((i) => ({ kind: 'integration', name: integrationDef(i.kind as IntegrationKind).name, message: i.lastError ?? 'It stopped working.' }))
    for (const def of AUTOMATIONS) {
      const row = byKey.get(def.key)
      if (!isOn(def, row)) continue
      const missing = missingRequirements(def, connected)
      // On by default but never touched (a new install without Shopify): not a problem to report.
      if (missing.length && !row) continue
      if (missing.length) {
        automations.blocked++
        problems.push({ kind: 'automation', name: def.title, message: `On, but can’t run: connect ${missing.map((g) => g.map((k) => integrationDef(k).name).join(' or ')).join(' and ')}.` })
      } else if (row?.pausedAt) automations.paused++
      else automations.on++
    }
    const count = (s: string) => byStatus.find((b) => b.status === s)?._count ?? 0
    let queue: Out<'automations.overview'>['queue'] = null
    try {
      const stats = await this.queue.stats()
      if (stats.length) queue = stats.reduce((a, s) => ({ waiting: a.waiting + s.waiting, running: a.running + s.running, failed: a.failed + s.failed }), { waiting: 0, running: 0, failed: 0 })
    } catch (err) {
      this.log.warn({ err: String(err) }, 'queue stats unavailable')
    }
    const seen = (hb?.value as { at?: string } | undefined)?.at
    return {
      automations,
      workflows: { on: workflows.filter((w) => w.enabled && !w.pausedAt).length, paused: workflows.filter((w) => w.enabled && w.pausedAt).length, total: workflows.length },
      last24h: { succeeded: count('succeeded') + count('waiting_approval'), failed: count('failed'), skipped: count('skipped') },
      scheduled,
      queue,
      workerOnline: !!seen && Date.now() - Date.parse(seen) < 2 * 60_000,
      recentFailures: failures.map((r) => toRunApi(r)),
      problems
    }
  }
}

function toState(
  def: AutomationDefinition,
  row: { enabled: boolean; config: unknown; pausedAt: Date | null } | null | undefined,
  last: { status: string; createdAt: Date } | null | undefined,
  scheduled: number
): AutomationState {
  const on = isOn(def, row)
  return {
    key: def.key,
    enabled: on,
    config: configOf(def, row),
    lastRunAt: last?.createdAt.toISOString() ?? null,
    lastStatus: last ? (last.status === 'failed' ? 'failed' : 'ok') : null,
    paused: on && !!row?.pausedAt,
    scheduled
  }
}
