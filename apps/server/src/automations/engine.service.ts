import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation, type Prisma } from '@nexora/db'
import {
  AUTOMATIONS,
  WorkflowInput,
  automationDef,
  integrationDef,
  missingRequirements,
  triggerDef,
  workflowNeeds,
  type AutomationTestResult,
  type EndpointId,
  type IntegrationKind,
  type OwnerNotificationSettings,
  type SpendGuard,
  type TriggerType,
  type WorkflowCondition
} from '@nexora/shared'
import type { Logger } from 'pino'
import { AiService } from '../ai/ai.service'
import { conflict, notFound } from '../core/errors'
import { LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { IntegrationsService } from '../integrations/integrations.service'
import { MessagingService } from '../messaging/messaging.service'
import { NotificationsService } from '../notifications/notifications.service'
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue'
import { AutomationDispatchJob, AutomationStepJob } from '../queue/jobs/automation-jobs'
import { SettingsService } from '../settings/settings.service'
import { ActionsService, SAFE_TO_REPEAT, reportBody } from './actions.service'
import { customerMessage } from './actions.text'
import { AutomationEventsService, fitKey, type NewEvent } from './automation-events.service'
import { describeCondition, evaluate, render } from './conditions'
import { ContextService, type EventContext } from './context.service'
import { HANDLERS } from './handlers'
import { configOf, isOn, type AutomationRow, type ConfigValue } from './state'
import { localParts, nextOpening, safeZone, zonedTime, type BusinessHours } from './time'
import { StepFailure, type EngineEvent, type EngineEventType, type PlanContext, type PlannedRun, type PlannedStep, type StepAction, type StepOutcome, type StepParams } from './types'

/** Screens that show automation state. */
export const AUTOMATION_SCREENS: EndpointId[] = ['automations.list', 'automations.runs', 'automations.overview', 'workflows.list']

/** Automations can't start chains of events deeper than this. */
const MAX_DEPTH = 3
/** A failed step is tried this many times in all, only when it certainly didn't happen. */
export const MAX_ATTEMPTS = 4
const RETRY_BASE_MS = 30_000
/** A customer message that couldn't go out within a day (paused, worker offline) is not sent late. */
const STALE_MS = 24 * 3_600_000
const CUSTOMER_FACING = new Set<StepAction>(['message_customer', 'confirm_order', 'reply', 'ai_reply', 'order_reply'])
/** A step still "running" after this was interrupted (crash, restart). */
const STUCK_MS = 15 * 60_000
/** A workflow that runs more often than this in an hour is paused: it is probably a mistake. */
export const WORKFLOW_HOURLY_LIMIT = 60
/** A schedule missed while the worker was off still runs if it is at most this late (same day). */
const SCHEDULE_CATCH_UP_MIN = 180

interface Env {
  businessId: string
  tz: string
  hours: BusinessHours
  owner: OwnerNotificationSettings
  guard: SpendGuard
  connected: Set<IntegrationKind>
  rows: Map<string, AutomationRow>
}

interface Subscriber {
  /** Catalog key or "workflow:<id>". */
  key: string
  title: string
  workflowId: string | null
  on: boolean
  paused: boolean
  /** Integrations still needed, by name. */
  needs: string[]
  events: EngineEventType[]
  trigger: TriggerType | null
  conditions: WorkflowCondition[]
  businessHoursOnly: boolean
  config: Record<string, ConfigValue>
  schedule: { at: string; weekday?: number } | null
  /** Last change by the owner: a time already past when they made it waits for the next day. */
  changedAt: Date | null
  plan(c: PlanContext): PlannedRun[]
}

type StepRow = Prisma.AutomationStepGetPayload<{ include: { run: true } }>

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

function toEvent(r: { id: string; businessId: string; type: string; subjectId: string | null; dedupeKey: string; payload: unknown; depth: number; occurredAt: Date }): EngineEvent {
  return { id: r.id, businessId: r.businessId, type: r.type as EngineEventType, subjectId: r.subjectId, dedupeKey: r.dedupeKey, payload: (r.payload ?? {}) as Record<string, unknown>, depth: r.depth, occurredAt: r.occurredAt }
}

/** Steps of an owner-built workflow, as engine steps. Customer messages carry a per-workflow intent, so each is sent once. */
function workflowSteps(id: string, def: WorkflowInput, e: EngineEvent): PlannedStep[] {
  return def.steps.map((s, i) => {
    const params: StepParams = { recheck: s.recheck }
    if (s.action === 'notify_owner') Object.assign(params, { template: s.message, title: def.name })
    if (s.action === 'message_customer') Object.assign(params, { template: s.message, provider: s.provider, intent: `wf:${id}:${i}:${e.subjectId ?? e.dedupeKey}` })
    if (s.action === 'reply') Object.assign(params, { template: s.message, intent: `wf:${id}:${i}:${String(e.payload.messageId ?? e.dedupeKey)}` })
    if (s.action === 'suggest_pause') Object.assign(params, { campaignId: e.subjectId ?? undefined })
    return { action: s.action, waitMinutes: s.waitMinutes, params }
  })
}

function workflowRunKey(def: WorkflowInput, e: EngineEvent, facts: Record<string, unknown>): string {
  // Ad results arrive every sync: a workflow acts at most once per campaign per day.
  if (def.trigger === 'campaign.results') return `campaign:${e.subjectId}:${String(facts.today ?? e.occurredAt.toISOString().slice(0, 10))}`
  return e.dedupeKey
}

function fmtWait(min: number): string {
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`
  return `${min} minute${min === 1 ? '' : 's'}`
}

/**
 * The automation engine (Phase 4). Events → matching automations and workflows → runs with
 * planned steps → step jobs. Everything is recorded before it happens, so a restart, a retried job
 * or a repeated event never repeats an action, and the queue (Sidequest on MySQL) keeps the plan
 * across restarts. Steps check again, just before running, that their automation is still on and
 * that what they act on is still true.
 */
@Injectable()
export class AutomationEngine {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(ContextService) private readonly context: ContextService,
    @Inject(ActionsService) private readonly actions: ActionsService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(IntegrationsService) private readonly integrations: IntegrationsService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(AutomationEventsService) private readonly automationEvents: AutomationEventsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  /* ------------------------------------------------------------ subscribers ---- */

  async env(businessId: string): Promise<Env> {
    const [b, hours, owner, guard, connected, rows] = await Promise.all([
      this.db.business.findUniqueOrThrow({ where: { id: businessId }, select: { timezone: true } }),
      this.settings.get(businessId, 'automations.settings'),
      this.settings.get(businessId, 'notifications.owner'),
      this.settings.get(businessId, 'ads.spendGuard'),
      this.integrations.connectedSet(businessId),
      this.db.automationSetting.findMany({ where: { businessId } })
    ])
    return { businessId, tz: safeZone(b.timezone), hours: hours.businessHours, owner, guard, connected, rows: new Map(rows.map((r) => [r.key, r])) }
  }

  private catalogSubscribers(env: Env): Subscriber[] {
    return AUTOMATIONS.map((def) => {
      const h = HANDLERS[def.key]!
      const row = env.rows.get(def.key)
      return {
        key: def.key,
        title: def.title,
        workflowId: null,
        on: isOn(def, row),
        paused: !!row?.pausedAt,
        needs: missingRequirements(def, env.connected).map((g) => g.map((k) => integrationDef(k).name).join(' or ')),
        events: h.schedule ? [] : h.on,
        trigger: null,
        conditions: [],
        businessHoursOnly: false,
        config: configOf(def, row),
        schedule: h.schedule ? { ...h.schedule({ owner: env.owner }) } : null,
        changedAt: row?.updatedAt ?? null,
        plan: (c) => h.plan(c)
      }
    })
  }

  private workflowSubscriber(w: { id: string; name: string; trigger: string; definition: unknown; enabled: boolean; pausedAt: Date | null; templateKey: string | null; updatedAt: Date }, env: Env): Subscriber | null {
    const parsed = WorkflowInput.safeParse({ ...(w.definition as object), name: w.name, trigger: w.trigger, templateKey: w.templateKey })
    if (!parsed.success) {
      this.log.warn({ workflowId: w.id }, 'stored workflow is invalid; it will not run')
      return null
    }
    const def = parsed.data
    const needs = workflowNeeds(def, env.connected)
    const isSchedule = def.trigger === 'schedule.daily' || def.trigger === 'schedule.weekly'
    return {
      key: `workflow:${w.id}`,
      title: w.name,
      workflowId: w.id,
      on: w.enabled,
      paused: !!w.pausedAt,
      needs,
      events: isSchedule ? [] : [def.trigger],
      trigger: def.trigger,
      conditions: def.conditions,
      businessHoursOnly: def.schedule.businessHoursOnly,
      config: {},
      schedule: isSchedule ? { at: def.schedule.at, weekday: def.trigger === 'schedule.weekly' ? def.schedule.weekday : undefined } : null,
      changedAt: w.updatedAt,
      plan: (c) => [{ runKey: workflowRunKey(def, c.event, c.facts), summary: def.name, steps: workflowSteps(w.id, def, c.event) }]
    }
  }

  private async subscribers(env: Env): Promise<Subscriber[]> {
    const workflows = await this.db.workflow.findMany({ where: { businessId: env.businessId } })
    return [...this.catalogSubscribers(env), ...workflows.map((w) => this.workflowSubscriber(w, env)).filter((s): s is Subscriber => !!s)]
  }

  private async subscriberFor(env: Env, run: { key: string; workflowId: string | null }): Promise<Subscriber | null> {
    if (run.workflowId) {
      const w = await this.db.workflow.findFirst({ where: { id: run.workflowId, businessId: env.businessId } })
      return w ? this.workflowSubscriber(w, env) : null
    }
    return automationDef(run.key) ? (this.catalogSubscribers(env).find((s) => s.key === run.key) ?? null) : null
  }

  private planContext(env: Env, event: EngineEvent, ctx: EventContext, sub: Subscriber): PlanContext {
    return {
      event,
      facts: ctx.facts,
      config: sub.config,
      owner: env.owner,
      guard: env.guard,
      hours: env.hours,
      isOn: (key) => {
        const def = automationDef(key)
        const row = env.rows.get(key)
        return !!def && isOn(def, row) && !row?.pausedAt && missingRequirements(def, env.connected).length === 0
      }
    }
  }

  private listens(sub: Subscriber, e: EngineEvent): boolean {
    if (e.type === 'schedule.daily' || e.type === 'schedule.weekly') return e.subjectId === sub.key
    return sub.events.includes(e.type)
  }

  /* --------------------------------------------------------------- dispatch ---- */

  /** Matches one event against every automation and workflow and plans their runs. Safe to repeat. */
  async dispatch(eventId: string): Promise<{ status: string; runs: number }> {
    const row = await this.db.automationEvent.findUnique({ where: { id: eventId } })
    if (!row || row.status !== 'pending') return { status: 'already handled', runs: 0 }
    await this.db.automationEvent.update({ where: { id: eventId }, data: { attempts: { increment: 1 } } })
    const ev = toEvent(row)
    let runs = 0
    if (ev.depth <= MAX_DEPTH) {
      const ctx = await this.context.load(ev)
      if (ctx) {
        const env = await this.env(ev.businessId)
        for (const sub of (await this.subscribers(env)).filter((s) => this.listens(s, ev))) runs += await this.start(env, ev, ctx, sub)
      }
    }
    await this.db.automationEvent.update({ where: { id: eventId }, data: { status: 'dispatched', dispatchedAt: new Date() } })
    if (runs) {
      await this.queueDue()
      await this.events.publish(ev.businessId, 'automation.ran', AUTOMATION_SCREENS)
    }
    return { status: 'dispatched', runs }
  }

  private async start(env: Env, ev: EngineEvent, ctx: EventContext, sub: Subscriber): Promise<number> {
    // Off, paused or missing a connection: nothing starts (paused automations don't catch up later).
    if (!sub.on || sub.paused || sub.needs.length) return 0
    if (sub.trigger && !evaluate(sub.trigger, sub.conditions, ctx.facts).ok) return 0
    if (sub.workflowId && (await this.overLimit(env, sub))) return 0
    let n = 0
    for (const p of sub.plan(this.planContext(env, ev, ctx, sub))) if (await this.createRun(env, ev, ctx, sub, p)) n++
    return n
  }

  private async createRun(env: Env, ev: EngineEvent, ctx: EventContext, sub: Subscriber, p: PlannedRun): Promise<boolean> {
    const now = new Date()
    const base = {
      businessId: env.businessId,
      key: sub.key.slice(0, 64),
      idempotencyKey: fitKey(`${sub.key}:${p.runKey}`),
      workflowId: sub.workflowId,
      eventId: ev.id,
      summary: (ctx.label ? `${p.summary} · ${ctx.label}` : p.summary).slice(0, 255),
      input: { title: sub.title, label: ctx.label, href: ctx.href, event: ev.type } as Prisma.InputJsonValue,
      startedAt: now
    }
    try {
      if (p.skip !== undefined) {
        await this.db.automationRun.create({ data: { ...base, status: 'skipped', detail: p.skip.slice(0, 1000), finishedAt: now } })
        return true
      }
      let at = now.getTime()
      const steps = p.steps.map((s, index) => {
        at += s.waitMinutes * 60_000
        if (sub.businessHoursOnly) at = nextOpening(env.hours, env.tz, new Date(at)).getTime()
        return { businessId: env.businessId, index, action: s.action, params: s.params as Prisma.InputJsonValue, scheduledFor: new Date(at) }
      })
      await this.db.automationRun.create({ data: { ...base, status: 'pending', nextStepAt: steps[0]?.scheduledFor ?? now, steps: { createMany: { data: steps } } } })
      return true
    } catch (e) {
      // Already planned for this event (or this order, or this campaign today).
      if (isUniqueViolation(e)) return false
      throw e
    }
  }

  private async overLimit(env: Env, sub: Subscriber): Promise<boolean> {
    const n = await this.db.automationRun.count({ where: { businessId: env.businessId, workflowId: sub.workflowId, createdAt: { gte: new Date(Date.now() - 3_600_000) } } })
    if (n < WORKFLOW_HOURLY_LIMIT) return false
    await this.db.workflow.updateMany({ where: { id: sub.workflowId!, pausedAt: null }, data: { pausedAt: new Date() } })
    await this.notifications.notify({
      businessId: env.businessId,
      event: 'automation_error',
      title: 'A workflow was paused',
      body: `“${sub.title}” started more than ${WORKFLOW_HOURLY_LIMIT} times in an hour, so NEXORA paused it to be safe. Check its conditions, then resume it.`,
      href: '/automations/',
      dedupeKey: `workflow_limit:${sub.workflowId}:${localParts(env.tz).date}`,
      force: true
    })
    await this.events.publish(env.businessId, 'automation.changed', AUTOMATION_SCREENS)
    return true
  }

  /** Queues every step that is due within a minute (except paused automations). Unique jobs: repeats are refused. */
  async queueDue(limit = 500): Promise<number> {
    const now = Date.now()
    const steps = await this.db.automationStep.findMany({
      where: { status: 'pending', scheduledFor: { lte: new Date(now + 60_000) } },
      select: { id: true, businessId: true, scheduledFor: true, run: { select: { key: true, workflowId: true } } },
      orderBy: { scheduledFor: 'asc' },
      take: limit
    })
    if (!steps.length) return 0
    const businessIds = [...new Set(steps.map((s) => s.businessId))]
    const [pausedAutomations, pausedWorkflows] = await Promise.all([
      this.db.automationSetting.findMany({ where: { businessId: { in: businessIds }, pausedAt: { not: null } }, select: { businessId: true, key: true } }),
      this.db.workflow.findMany({ where: { businessId: { in: businessIds }, pausedAt: { not: null } }, select: { id: true } })
    ])
    const paused = new Set([...pausedAutomations.map((p) => `${p.businessId}|${p.key}`)])
    const pausedWf = new Set(pausedWorkflows.map((w) => w.id))
    let queued = 0
    for (const s of steps) {
      if (s.run.workflowId ? pausedWf.has(s.run.workflowId) : paused.has(`${s.businessId}|${s.run.key}`)) continue
      try {
        const r = await this.queue.enqueue(AutomationStepJob, [s.id], { queue: 'automations', unique: true, maxAttempts: 2, delayMs: Math.max(0, s.scheduledFor.getTime() - now), timeoutMs: 5 * 60_000 })
        if (!r.duplicate) queued++
      } catch (err) {
        this.log.warn({ err: String(err) }, 'automation step not queued; the next tick will try again')
        break
      }
    }
    return queued
  }

  /* ------------------------------------------------------------------ steps ---- */

  /** Runs one planned step, once. */
  async runStep(stepId: string): Promise<string> {
    const step = await this.db.automationStep.findUnique({ where: { id: stepId }, include: { run: true } })
    if (!step || step.status !== 'pending') return 'not pending'
    if (step.scheduledFor.getTime() > Date.now() + 5_000) return 'not due yet'
    const env = await this.env(step.businessId)
    const sub = await this.subscriberFor(env, step.run)
    if (!sub || !sub.on) {
      await this.cancelSteps({ id: step.runId }, sub ? 'Switched off before it ran.' : 'Removed before it ran.')
      return 'cancelled'
    }
    if (sub.paused) return 'paused'
    if (sub.needs.length) return this.finish(env, sub, step, { status: 'skipped', summary: `Not done: connect ${sub.needs.join(' and ')} first.` })
    if (CUSTOMER_FACING.has(step.action as StepAction) && Date.now() - step.scheduledFor.getTime() > STALE_MS)
      return this.finish(env, sub, step, { status: 'skipped', summary: 'Not sent: it was due more than a day ago (paused or offline), so it would be out of date.' })

    // Claim it: from here on it is "running", so no other job can start it.
    const claimed = await this.db.automationStep.updateMany({ where: { id: step.id, status: 'pending' }, data: { status: 'running', attempts: { increment: 1 }, startedAt: new Date() } })
    if (claimed.count !== 1) return 'taken'
    step.attempts += 1

    const evRow = step.run.eventId ? await this.db.automationEvent.findUnique({ where: { id: step.run.eventId } }) : null
    const ctx = evRow ? await this.context.load(toEvent(evRow)) : null
    if (!ctx) return this.finish(env, sub, step, { status: 'skipped', summary: 'What it was about no longer exists.' })

    const params = step.params as StepParams
    const guard = this.guard(params, ctx)
    if (guard) {
      // A reminder that is no longer needed ends the whole run.
      await this.cancelSteps({ id: step.runId }, 'No longer needed.', step.id)
      return this.finish(env, sub, step, { status: 'skipped', summary: guard })
    }
    if (sub.trigger && params.recheck) {
      const r = evaluate(sub.trigger, sub.conditions, ctx.facts)
      if (!r.ok) return this.finish(env, sub, step, { status: 'skipped', summary: `Not done: ${r.failed.join('; ')} no longer holds.` })
    }

    let outcome: StepOutcome
    try {
      outcome = await this.actions.execute({ stepId: step.id, businessId: step.businessId, action: step.action as StepAction, params, title: sub.title, source: sub.key, lastAttempt: step.attempts >= MAX_ATTEMPTS, context: ctx })
    } catch (e) {
      if (e instanceof StepFailure) outcome = { status: 'failed', summary: e.message, retryable: e.retryable, inDoubt: e.inDoubt }
      else {
        this.log.error({ err: e, stepId }, 'automation step failed unexpectedly')
        const safe = SAFE_TO_REPEAT.has(step.action as StepAction)
        outcome = { status: 'failed', summary: 'Something went wrong in NEXORA while doing this.', retryable: safe, inDoubt: !safe }
      }
    }
    return this.finish(env, sub, step, outcome)
  }

  private guard(params: StepParams, ctx: EventContext): string | null {
    if (!params.guard) return null
    if (ctx.facts['order.cancelled'] === true) return 'The order was cancelled.'
    const state = ctx.facts['order.confirmation']
    if (params.guard === 'pending' && state !== 'pending') return 'The order was already confirmed or answered.'
    if (params.guard === 'awaiting_reply' && state !== 'awaiting_reply') return state === 'pending' ? 'No answer is awaited: no confirmation request was sent, or the customer asked for something else.' : 'The customer already answered.'
    return null
  }

  private async finish(env: Env, sub: Subscriber, step: StepRow, o: StepOutcome): Promise<string> {
    const now = new Date()
    if (o.status === 'failed' && o.retryable && step.attempts < MAX_ATTEMPTS) {
      // Certainly didn't happen: try again later (30 s, 2 min, 8 min). The tick queues it when due.
      await this.db.automationStep.update({ where: { id: step.id }, data: { status: 'pending', scheduledFor: new Date(now.getTime() + RETRY_BASE_MS * 4 ** (step.attempts - 1)), error: o.summary.slice(0, 1000), summary: `Will try again: ${o.summary}`.slice(0, 255) } })
      await this.settleRun(step.runId)
      return 'retry later'
    }
    await this.db.automationStep.update({
      where: { id: step.id },
      data: {
        status: o.status,
        summary: o.summary.slice(0, 255),
        error: o.status === 'failed' ? o.summary.slice(0, 1000) : null,
        inDoubt: o.status === 'failed' && o.inDoubt,
        output: o.status !== 'failed' && o.output ? (o.output as Prisma.InputJsonValue) : undefined,
        finishedAt: now
      }
    })
    const status = await this.settleRun(step.runId)
    if (status === 'failed') await this.failureAlert(env, sub, o.summary)
    return o.status
  }

  /** The run's status follows its steps. */
  async settleRun(runId: string): Promise<string> {
    const run = await this.db.automationRun.findUniqueOrThrow({ where: { id: runId }, include: { steps: { orderBy: { index: 'asc' } } } })
    const open = run.steps.filter((s) => s.status === 'pending' || s.status === 'running')
    const has = (st: string) => run.steps.some((s) => s.status === st)
    const detail = run.steps.map((s) => s.summary).filter(Boolean).join(' · ').slice(0, 1000) || null
    let status: Prisma.AutomationRunUpdateInput['status']
    if (open.length) {
      status = 'pending'
      await this.db.automationRun.update({ where: { id: runId }, data: { status, detail, nextStepAt: new Date(Math.min(...open.map((s) => s.scheduledFor.getTime()))) } })
    } else {
      status = has('failed') ? 'failed' : has('waiting_approval') ? 'waiting_approval' : has('succeeded') ? 'succeeded' : has('cancelled') ? 'cancelled' : 'skipped'
      const error = run.steps.find((s) => s.status === 'failed')?.error ?? null
      await this.db.automationRun.update({ where: { id: runId }, data: { status, detail, error, nextStepAt: null, finishedAt: new Date(), attempts: run.steps.reduce((n, s) => n + s.attempts, 0) } })
    }
    await this.events.publish(run.businessId, 'automation.ran', AUTOMATION_SCREENS)
    return status as string
  }

  private async failureAlert(env: Env, sub: Subscriber, error: string): Promise<void> {
    const def = automationDef('business.system_alerts')!
    if (!isOn(def, env.rows.get(def.key)) || env.rows.get(def.key)?.pausedAt) return
    const n = await this.db.automationRun.count({ where: { businessId: env.businessId, key: sub.key, status: 'failed', finishedAt: { gte: new Date(Date.now() - 86_400_000) } } })
    if (n < 3) return
    await this.notifications.notify({
      businessId: env.businessId,
      event: 'automation_error',
      title: 'An automation keeps failing',
      body: `“${sub.title}” failed ${n} times in the last 24 hours. Latest problem: ${error}`,
      href: '/automations/',
      dedupeKey: `automation_error:${sub.key}:${localParts(env.tz).date}`
    })
  }

  /** Cancels every planned step of the matching runs (switching off, stopping a run). */
  async cancelSteps(where: Prisma.AutomationRunWhereInput, reason: string, exceptStepId?: string): Promise<number> {
    const runs = await this.db.automationRun.findMany({ where: { ...where, status: 'pending' }, select: { id: true } })
    for (const r of runs) {
      await this.db.automationStep.updateMany({ where: { runId: r.id, status: 'pending', ...(exceptStepId ? { id: { not: exceptStepId } } : {}) }, data: { status: 'cancelled', summary: reason.slice(0, 255), finishedAt: new Date() } })
      await this.settleRun(r.id)
    }
    return runs.length
  }

  /* --------------------------------------------------------- owner actions ---- */

  async stopRun(businessId: string, runId: string): Promise<void> {
    const run = await this.db.automationRun.findFirst({ where: { id: runId, businessId } })
    if (!run) throw notFound('run')
    if (run.status !== 'pending') throw conflict('Nothing in this run is still waiting.')
    await this.cancelSteps({ id: runId }, 'Stopped by you.')
  }

  /** Tries failed steps again, only those that certainly didn't happen. */
  async retryRun(businessId: string, runId: string): Promise<void> {
    const run = await this.db.automationRun.findFirst({ where: { id: runId, businessId }, include: { steps: true } })
    if (!run) throw notFound('run')
    const safe = run.steps.filter((s) => s.status === 'failed' && !s.inDoubt)
    if (run.status !== 'failed' || !safe.length) {
      throw conflict(run.steps.some((s) => s.inDoubt) ? 'NEXORA can’t tell whether this already happened, so it won’t try again. Check it yourself.' : 'There is nothing to try again in this run.')
    }
    const env = await this.env(businessId)
    const sub = await this.subscriberFor(env, run)
    if (!sub?.on) throw conflict('This automation is switched off. Switch it on first, then try again.')
    await this.db.automationStep.updateMany({ where: { id: { in: safe.map((s) => s.id) }, status: 'failed' }, data: { status: 'pending', scheduledFor: new Date(), error: null, summary: 'Trying again', finishedAt: null } })
    await this.db.automationRun.update({ where: { id: runId }, data: { status: 'pending', finishedAt: null } })
    await this.settleRun(runId)
    await this.queueDue()
  }

  /* ------------------------------------------------------------------- tick ---- */

  /**
   * Every minute in the worker: recovers interrupted steps, raises schedule and connection-problem
   * events, dispatches events whose job never arrived, and queues due steps. After a restart this
   * is what continues everything that was planned.
   */
  async tick(now = new Date()): Promise<Record<string, number>> {
    const out = { recovered: 0, scheduled: 0, problems: 0, dispatched: 0, steps: 0 }

    const stuck = await this.db.automationStep.findMany({ where: { status: 'running', startedAt: { lt: new Date(now.getTime() - STUCK_MS) } }, select: { id: true, runId: true, action: true, attempts: true }, take: 200 })
    for (const s of stuck) {
      const safe = SAFE_TO_REPEAT.has(s.action as StepAction) && s.attempts < MAX_ATTEMPTS
      await this.db.automationStep.updateMany({
        where: { id: s.id, status: 'running' },
        data: safe
          ? { status: 'pending', scheduledFor: now, summary: 'Interrupted; trying again' }
          : { status: 'failed', inDoubt: true, finishedAt: now, summary: 'Interrupted (NEXORA restarted)', error: 'NEXORA was interrupted while doing this and can’t tell whether it happened, so it won’t repeat it. Check it yourself.' }
      })
      await this.settleRun(s.runId)
      out.recovered++
    }

    for (const b of await this.db.business.findMany({ select: { id: true } })) {
      const env = await this.env(b.id)
      const local = localParts(env.tz, now)
      const events: NewEvent[] = []
      for (const sub of await this.subscribers(env)) {
        if (!sub.schedule || !sub.on || sub.paused || sub.needs.length) continue
        if (sub.schedule.weekday !== undefined && sub.schedule.weekday !== local.weekday) continue
        const late = minutes(local.time) - minutes(sub.schedule.at)
        if (late < 0 || late > SCHEDULE_CATCH_UP_MIN) continue
        // Switched on or edited after today's time: first run is the next one, not "now".
        if (sub.changedAt && sub.changedAt > zonedTime(env.tz, local.date, sub.schedule.at)) continue
        events.push({ type: sub.schedule.weekday !== undefined ? 'schedule.weekly' : 'schedule.daily', subjectId: sub.key, dedupeKey: `schedule:${sub.key}:${local.date}`, payload: { date: local.date }, occurredAt: now })
      }
      const broken = await this.db.integration.findMany({ where: { businessId: b.id, status: 'error', enabled: true }, select: { kind: true, lastError: true } })
      for (const i of broken) {
        events.push({ type: 'integration.problem', subjectId: i.kind, dedupeKey: `integration.problem:${i.kind}:${local.date}`, payload: { kind: i.kind, name: integrationDef(i.kind as IntegrationKind).name, problem: i.lastError ?? 'It stopped working.' }, occurredAt: now })
      }
      const n = await this.automationEvents.emit(b.id, events)
      out.scheduled += n
      out.problems += broken.length
    }

    const stranded = await this.db.automationEvent.findMany({ where: { status: 'pending', createdAt: { lt: new Date(now.getTime() - 20_000) } }, select: { id: true, attempts: true }, take: 200 })
    for (const e of stranded) {
      if (e.attempts >= 5) {
        await this.db.automationEvent.update({ where: { id: e.id }, data: { status: 'failed' } })
        continue
      }
      const r = await this.queue.enqueue(AutomationDispatchJob, [e.id], { queue: 'automations', unique: true, maxAttempts: 5 })
      if (!r.duplicate) out.dispatched++
    }
    // Events raised by this tick are dispatched straight away.
    for (const e of await this.db.automationEvent.findMany({ where: { status: 'pending', createdAt: { gte: new Date(now.getTime() - 20_000) } }, select: { id: true }, take: 200 })) {
      const r = await this.queue.enqueue(AutomationDispatchJob, [e.id], { queue: 'automations', unique: true, maxAttempts: 5 })
      if (!r.duplicate) out.dispatched++
    }

    out.steps = await this.queueDue()
    return out
  }

  /* ------------------------------------------------------------------- test ---- */

  async testAutomation(businessId: string, key: string): Promise<AutomationTestResult> {
    const env = await this.env(businessId)
    const sub = this.catalogSubscribers(env).find((s) => s.key === key)
    if (!sub) throw notFound('automation')
    const type: EngineEventType | undefined = sub.schedule ? (sub.schedule.weekday !== undefined ? 'schedule.weekly' : 'schedule.daily') : sub.events[0]
    if (!type) return { wouldRun: false, sample: null, summary: 'This is a setting other parts of NEXORA follow; it doesn’t run on its own.', steps: [] }
    return this.test(env, { ...sub, on: true, paused: false }, type)
  }

  async testWorkflow(businessId: string, draft: WorkflowInput): Promise<AutomationTestResult> {
    const env = await this.env(businessId)
    const sub = this.workflowSubscriber({ id: 'test', name: draft.name, trigger: draft.trigger, definition: draft, enabled: true, pausedAt: null, templateKey: draft.templateKey, updatedAt: new Date() }, env)
    if (!sub) return { wouldRun: false, sample: null, summary: 'This workflow isn’t complete yet.', steps: [] }
    return this.test(env, sub, draft.trigger)
  }

  /** What would happen with the most recent real record. Nothing is sent or changed. */
  private async test(env: Env, sub: Subscriber, type: EngineEventType): Promise<AutomationTestResult> {
    const isSchedule = type === 'schedule.daily' || type === 'schedule.weekly'
    const sample = await this.context.sample(env.businessId, type as TriggerType)
    const noun = type.startsWith('order.') ? 'matching order' : type === 'stock.low' ? 'product with stock' : type === 'campaign.results' ? 'campaign' : type === 'message.received' ? 'customer message' : type === 'integration.problem' ? 'connection with a problem' : 'record'
    if (!sample) return { wouldRun: false, sample: null, summary: `There is no ${noun} in NEXORA yet to test with. Nothing was sent.`, steps: [] }
    const now = new Date()
    const ev: EngineEvent = { id: 'test', businessId: env.businessId, type, subjectId: isSchedule ? sub.key : sample.subjectId, dedupeKey: `test:${now.getTime()}`, payload: sample.payload, depth: 0, occurredAt: now }
    const ctx = await this.context.load(ev, now)
    if (!ctx) return { wouldRun: false, sample: null, summary: `The ${noun} found can’t be read. Nothing was sent.`, steps: [] }
    const label = ctx.label ?? (isSchedule ? 'today’s figures' : 'the latest data')
    const steps: AutomationTestResult['steps'] = []
    if (sub.trigger) {
      for (const c of sub.conditions) steps.push({ text: `Condition: ${describeCondition(sub.trigger, c)}`, ok: evaluate(sub.trigger, [c], ctx.facts).ok })
      if (steps.some((s) => !s.ok)) return { wouldRun: false, sample: ctx.label, summary: `With ${label}, it wouldn’t run: a condition doesn’t hold. Nothing was sent.`, steps }
    }
    const runs = sub.plan(this.planContext(env, ev, ctx, sub))
    if (!runs.length) return { wouldRun: false, sample: ctx.label, summary: `With ${label}, it wouldn’t do anything (it doesn’t apply, or the matching notification is switched off). Nothing was sent.`, steps }
    for (const r of runs) {
      if (r.skip !== undefined) {
        steps.push({ text: r.skip, ok: false })
        continue
      }
      let wait = 0
      for (const s of r.steps) {
        wait += s.waitMinutes
        const d = await this.describe(env, s, ctx)
        steps.push({ text: `${wait ? `After ${fmtWait(wait)}: ` : ''}${d.text}`, ok: d.ok })
      }
    }
    const ready = steps.every((s) => s.ok)
    const needs = sub.needs.length ? ` It needs ${sub.needs.join(' and ')} connected first.` : ''
    return { wouldRun: ready && !sub.needs.length, sample: ctx.label, summary: `With ${label}, this is what would happen.${needs} Nothing was sent.`, steps }
  }

  private async describe(env: Env, s: PlannedStep, ctx: EventContext): Promise<{ text: string; ok: boolean }> {
    const v = ctx.vars
    const p = s.params
    switch (s.action) {
      case 'notify_owner': {
        const where = env.owner.whatsappEnabled ? 'in NEXORA and on WhatsApp' : 'in NEXORA'
        return { text: `Notify you ${where}: “${render(p.title ?? '', v)}” — ${render(p.template ?? '', v)}`, ok: true }
      }
      case 'message_customer':
      case 'confirm_order': {
        const text = customerMessage(p, v)
        if (!ctx.order?.phone) return { text: `WhatsApp to the customer: “${text}” — not possible: no phone number`, ok: false }
        const blocked = await this.messaging.whatsAppReadiness(env.businessId, p.provider)
        return { text: `WhatsApp to ${ctx.order.customerName || 'the customer'}: “${text}”${blocked ? ` — not possible yet: ${blocked}` : ''}`, ok: !blocked }
      }
      case 'reply':
        return ctx.conversationId ? { text: `Reply: “${render(p.template ?? '', v)}” (only within 24 hours of the customer’s message)`, ok: true } : { text: 'Reply — not possible: no conversation', ok: false }
      case 'flag_order':
        return { text: `Flag ${ctx.label ?? 'the order'} for review`, ok: !!ctx.order }
      case 'mark_no_response':
        return { text: 'Mark the order “No response” if the customer still hasn’t answered', ok: true }
      case 'risk_check':
        return { text: 'Check the order for duplicates and unusual details, and tell you if it needs a look', ok: true }
      case 'suggest_pause':
        return { text: `Suggest pausing ${ctx.label ?? 'the campaign'} on the Ads page (nothing changes until you approve)`, ok: !!ctx.facts['campaign.id'] }
      case 'pause_campaign':
        return { text: env.guard.mode === 'automatic' ? `Pause ${ctx.label ?? 'the campaign'} (your spending limits allow automatic changes)` : `Suggest pausing ${ctx.label ?? 'the campaign'} (your spending limits ask for approval)`, ok: true }
      case 'budget_change':
        return { text: `${p.suggestOnly || env.guard.mode !== 'automatic' ? 'Suggest changing' : 'Change'} the daily budget of ${ctx.label ?? 'the campaign'} to ${p.to?.toFixed(2)}: ${p.reason ?? ''}`, ok: true }
      case 'report':
        return { text: `Send you: ${reportBody(p.kind ?? 'daily', v)}`, ok: true }
      case 'ai_reply':
        return this.describeAiReply(env, ctx)
      case 'order_reply':
        return { text: { confirm: 'Mark the order confirmed and thank the customer', cancel: p.onCancel === 'cancel' ? 'Cancel the order in Shopify (no refund) and tell the customer' : 'Pass the cancellation request to you', address: p.addressOn ? 'Ask the customer for the new address' : 'Pass the address change to you', address_text: 'Read the new address and change it in Shopify' }[p.reply ?? 'confirm'], ok: !!ctx.order }
    }
  }
  private async describeAiReply(env: Env, ctx: EventContext): Promise<{ text: string; ok: boolean }> {
    if (!ctx.conversationId) return { text: 'Answer with AI — not possible: no conversation', ok: false }
    const blocked = await this.ai.unavailable(env.businessId)
    if (blocked) return { text: `Answer with AI — not possible now: ${blocked.userMessage}`, ok: false }
    const mode = await this.db.conversation.findUnique({ where: { id: ctx.conversationId }, select: { mode: true, needsHuman: true } })
    if (!mode || mode.mode === 'human' || mode.needsHuman) return { text: 'Stay silent: you are handling this conversation yourself', ok: true }
    return { text: mode.mode === 'auto' ? 'Answer with AI from your information, or pass it to you when unsure' : 'Prepare a reply with AI; it waits in your inbox until you send it', ok: true }
  }
}
