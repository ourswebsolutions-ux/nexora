import { Controller, Inject, Req } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import { validateWorkflow, workflowNeeds, type Workflow, type WorkflowInput } from '@nexora/shared'
import type { Request } from 'express'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { conflict, invalid, notFound } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { IntegrationsService } from '../integrations/integrations.service'
import { AUTOMATION_SCREENS, AutomationEngine } from './engine.service'

/** A business can have this many workflows. */
export const MAX_WORKFLOWS = 50

type Row = { id: string; name: string; templateKey: string | null; trigger: string; definition: unknown; enabled: boolean; pausedAt: Date | null; createdAt: Date }

/**
 * Workflows the owner builds: a trigger, conditions, up to five steps and a schedule. New
 * workflows start switched off; switching one on needs every integration it uses.
 */
@Controller()
export class WorkflowsController {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(IntegrationsService) private readonly integrations: IntegrationsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(AutomationEngine) private readonly engine: AutomationEngine
  ) {}

  private check(input: WorkflowInput): void {
    const errors = validateWorkflow(input)
    if (Object.keys(errors).length) throw invalid(Object.values(errors)[0]!, errors)
  }

  private definition(input: WorkflowInput): Prisma.InputJsonValue {
    return { conditions: input.conditions, steps: input.steps, schedule: input.schedule } as unknown as Prisma.InputJsonValue
  }

  private async find(businessId: string, id: string): Promise<Row> {
    const w = await this.db.workflow.findFirst({ where: { id, businessId } })
    if (!w) throw notFound('workflow')
    return w
  }

  private async toApi(businessId: string, rows: Row[]): Promise<Workflow[]> {
    if (!rows.length) return []
    const ids = rows.map((r) => r.id)
    const [connected, last, recent] = await Promise.all([
      this.integrations.connectedSet(businessId),
      this.db.automationRun.findMany({ where: { businessId, workflowId: { in: ids }, status: { in: ['succeeded', 'failed', 'waiting_approval'] } }, orderBy: { createdAt: 'desc' }, distinct: ['workflowId'], select: { workflowId: true, status: true, createdAt: true } }),
      this.db.automationRun.groupBy({ by: ['workflowId'], where: { businessId, workflowId: { in: ids }, createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } }, _count: true })
    ])
    return rows.map((w) => {
      const d = (w.definition ?? {}) as Pick<WorkflowInput, 'conditions' | 'steps' | 'schedule'>
      const l = last.find((x) => x.workflowId === w.id)
      const steps = d.steps ?? []
      return {
        id: w.id,
        name: w.name,
        templateKey: w.templateKey,
        trigger: w.trigger as WorkflowInput['trigger'],
        conditions: d.conditions ?? [],
        steps,
        schedule: d.schedule ?? { at: '09:00', weekday: 1, businessHoursOnly: false },
        enabled: w.enabled,
        paused: w.enabled && !!w.pausedAt,
        lastRunAt: l?.createdAt.toISOString() ?? null,
        lastStatus: l ? (l.status === 'failed' ? 'failed' : 'ok') : null,
        runs7d: recent.find((x) => x.workflowId === w.id)?._count ?? 0,
        needs: workflowNeeds({ trigger: w.trigger as WorkflowInput['trigger'], conditions: d.conditions ?? [], steps }, connected),
        createdAt: w.createdAt.toISOString()
      }
    })
  }

  private async one(businessId: string, id: string): Promise<Workflow> {
    return (await this.toApi(businessId, [await this.find(businessId, id)]))[0]!
  }

  private async changed(businessId: string): Promise<void> {
    await this.events.publish(businessId, 'automation.changed', AUTOMATION_SCREENS)
  }

  @Endpoint('workflows.list')
  async list(@Ctx() ctx: AuthContext): Promise<Out<'workflows.list'>> {
    return this.toApi(ctx.businessId, await this.db.workflow.findMany({ where: { businessId: ctx.businessId }, orderBy: { createdAt: 'desc' } }))
  }

  @Requires('automations:manage')
  @Endpoint('workflows.create')
  async create(@Ctx() ctx: AuthContext, @Input() input: In<'workflows.create'>, @Req() req: Request): Promise<Out<'workflows.create'>> {
    this.check(input)
    if ((await this.db.workflow.count({ where: { businessId: ctx.businessId } })) >= MAX_WORKFLOWS) throw conflict(`You can have up to ${MAX_WORKFLOWS} workflows. Delete one you don’t use first.`)
    const w = await this.db.workflow.create({ data: { businessId: ctx.businessId, name: input.name, templateKey: input.templateKey, trigger: input.trigger, definition: this.definition(input), enabled: false } })
    await this.audit.record({ action: 'workflow.created', businessId: ctx.businessId, userId: ctx.userId, target: w.id, meta: { name: w.name, trigger: w.trigger }, req })
    await this.changed(ctx.businessId)
    return this.one(ctx.businessId, w.id)
  }

  @Requires('automations:manage')
  @Endpoint('workflows.update')
  async update(@Ctx() ctx: AuthContext, @Input() input: In<'workflows.update'>, @Req() req: Request): Promise<Out<'workflows.update'>> {
    const { id, ...draft } = input
    await this.find(ctx.businessId, id)
    this.check(draft)
    if ((await this.db.workflow.findUniqueOrThrow({ where: { id } })).enabled) {
      const needs = workflowNeeds(draft, await this.integrations.connectedSet(ctx.businessId))
      if (needs.length) throw conflict(`Connect ${needs.join(' and ')} first, or switch the workflow off before saving.`)
    }
    await this.db.workflow.update({ where: { id }, data: { name: draft.name, templateKey: draft.templateKey, trigger: draft.trigger, definition: this.definition(draft) } })
    // Planned steps used the old version: they are cancelled rather than sent with outdated text.
    await this.engine.cancelSteps({ businessId: ctx.businessId, workflowId: id }, 'The workflow was changed before this ran.')
    await this.audit.record({ action: 'workflow.updated', businessId: ctx.businessId, userId: ctx.userId, target: id, meta: { name: draft.name, trigger: draft.trigger }, req })
    await this.changed(ctx.businessId)
    return this.one(ctx.businessId, id)
  }

  @Requires('automations:manage')
  @Endpoint('workflows.delete')
  async remove(@Ctx() ctx: AuthContext, @Input() input: In<'workflows.delete'>, @Req() req: Request): Promise<Out<'workflows.delete'>> {
    const w = await this.find(ctx.businessId, input.id)
    await this.engine.cancelSteps({ businessId: ctx.businessId, workflowId: w.id }, 'The workflow was deleted before this ran.')
    await this.db.workflow.delete({ where: { id: w.id } })
    await this.audit.record({ action: 'workflow.deleted', businessId: ctx.businessId, userId: ctx.userId, target: w.id, meta: { name: w.name }, req })
    await this.changed(ctx.businessId)
    return { ok: true }
  }

  @Requires('automations:manage')
  @Endpoint('workflows.setEnabled')
  async setEnabled(@Ctx() ctx: AuthContext, @Input() input: In<'workflows.setEnabled'>, @Req() req: Request): Promise<Out<'workflows.setEnabled'>> {
    const w = await this.find(ctx.businessId, input.id)
    if (input.enabled) {
      const d = w.definition as Pick<WorkflowInput, 'conditions' | 'steps'>
      const needs = workflowNeeds({ trigger: w.trigger as WorkflowInput['trigger'], conditions: d.conditions ?? [], steps: d.steps ?? [] }, await this.integrations.connectedSet(ctx.businessId))
      if (needs.length) throw conflict(`Connect ${needs.join(' and ')} first.`)
    }
    // Switching on starts fresh (not paused); switching off cancels anything planned.
    await this.db.workflow.update({ where: { id: w.id }, data: { enabled: input.enabled, pausedAt: null } })
    if (!input.enabled) await this.engine.cancelSteps({ businessId: ctx.businessId, workflowId: w.id }, 'Switched off before it ran.')
    await this.audit.record({ action: input.enabled ? 'workflow.enabled' : 'workflow.disabled', businessId: ctx.businessId, userId: ctx.userId, target: w.id, meta: { name: w.name }, req })
    await this.changed(ctx.businessId)
    return this.one(ctx.businessId, w.id)
  }

  @Requires('automations:manage')
  @Endpoint('workflows.setPaused')
  async setPaused(@Ctx() ctx: AuthContext, @Input() input: In<'workflows.setPaused'>, @Req() req: Request): Promise<Out<'workflows.setPaused'>> {
    const w = await this.find(ctx.businessId, input.id)
    if (!w.enabled) throw conflict('Switch it on first.')
    await this.db.workflow.update({ where: { id: w.id }, data: { pausedAt: input.paused ? (w.pausedAt ?? new Date()) : null } })
    if (!input.paused) await this.engine.queueDue().catch(() => 0)
    await this.audit.record({ action: input.paused ? 'workflow.paused' : 'workflow.resumed', businessId: ctx.businessId, userId: ctx.userId, target: w.id, meta: { name: w.name }, req })
    await this.changed(ctx.businessId)
    return this.one(ctx.businessId, w.id)
  }

  /** What the draft would do with the latest real data. Nothing is sent or saved. */
  @Requires('automations:manage')
  @Endpoint('workflows.test')
  async test(@Ctx() ctx: AuthContext, @Input() input: In<'workflows.test'>): Promise<Out<'workflows.test'>> {
    this.check(input)
    return this.engine.testWorkflow(ctx.businessId, input)
  }
}

