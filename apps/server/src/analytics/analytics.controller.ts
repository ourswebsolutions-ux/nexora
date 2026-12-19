import { Controller, Inject, Req, StreamableFile } from '@nestjs/common'
import type { Request } from 'express'
import { AssistantService } from '../ai/assistant.service'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import { RateLimitService } from '../auth/rate-limit.service'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { PrismaService } from '../core/providers'
import { AnalyticsService } from './analytics.service'
import { exportReport, type ExportedFile } from './export'
import { checkRange } from './range'
import { ReportsService } from './reports.service'

const file = (f: ExportedFile) => new StreamableFile(f.data, { type: f.type, disposition: `attachment; filename="${f.name}"` })

/** Dashboard, analytics, costs, insights, reports and the owner's assistant. */
@Controller()
export class AnalyticsController {
  constructor(
    @Inject(AnalyticsService) private readonly analytics: AnalyticsService,
    @Inject(ReportsService) private readonly reports: ReportsService,
    @Inject(AssistantService) private readonly assistant: AssistantService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PrismaService) private readonly db: PrismaService
  ) {}

  @Endpoint('dashboard.summary')
  summary(@Ctx() ctx: AuthContext, @Input() input: In<'dashboard.summary'>): Promise<Out<'dashboard.summary'>> {
    return this.analytics.dashboard(ctx.businessId, input.range)
  }

  @Endpoint('dashboard.activity')
  activity(@Ctx() ctx: AuthContext, @Input() input: In<'dashboard.activity'>): Promise<Out<'dashboard.activity'>> {
    return this.analytics.activity(ctx.businessId, input.limit)
  }

  @Endpoint('analytics.report')
  report(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.report'>): Promise<Out<'analytics.report'>> {
    return this.analytics.report(ctx.businessId, input.range, input.granularity)
  }

  private async businessName(id: string): Promise<string> {
    return (await this.db.business.findUniqueOrThrow({ where: { id }, select: { name: true } })).name
  }

  @Requires('business:read')
  @Endpoint('analytics.export')
  async export(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.export'>): Promise<StreamableFile> {
    checkRange(input.range)
    return file(await exportReport(await this.reports.snapshot(ctx.businessId, input.range), input.format, await this.businessName(ctx.businessId)))
  }

  /* ----------------------------------------------------------------- costs ---- */

  @Endpoint('analytics.costs')
  costs(@Ctx() ctx: AuthContext): Promise<Out<'analytics.costs'>> {
    return this.analytics.costs(ctx.businessId)
  }

  @Requires('business:manage')
  @Endpoint('analytics.updateCosts')
  async updateCosts(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.updateCosts'>, @Req() req: Request): Promise<Out<'analytics.updateCosts'>> {
    const before = await this.analytics.costs(ctx.businessId)
    const saved = await this.analytics.updateCosts(ctx.businessId, input)
    await this.audit.record({ action: 'analytics.costs_updated', businessId: ctx.businessId, userId: ctx.userId, meta: { before, after: saved }, req })
    return saved
  }

  @Endpoint('analytics.productCosts')
  productCosts(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.productCosts'>): Promise<Out<'analytics.productCosts'>> {
    return this.analytics.productCosts(ctx.businessId, input.show)
  }

  @Requires('business:manage')
  @Endpoint('analytics.setProductCost')
  async setProductCost(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.setProductCost'>): Promise<Out<'analytics.setProductCost'>> {
    await this.analytics.setProductCost(ctx.businessId, input.variantId, input.cost)
    return { ok: true }
  }

  @Endpoint('analytics.expenses')
  expenses(@Ctx() ctx: AuthContext): Promise<Out<'analytics.expenses'>> {
    return this.analytics.expenses(ctx.businessId)
  }

  @Requires('business:manage')
  @Endpoint('analytics.createExpense')
  createExpense(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.createExpense'>): Promise<Out<'analytics.createExpense'>> {
    return this.analytics.saveExpense(ctx.businessId, input)
  }

  @Requires('business:manage')
  @Endpoint('analytics.updateExpense')
  updateExpense(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.updateExpense'>): Promise<Out<'analytics.updateExpense'>> {
    return this.analytics.saveExpense(ctx.businessId, input, input.id)
  }

  @Requires('business:manage')
  @Endpoint('analytics.deleteExpense')
  async deleteExpense(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.deleteExpense'>): Promise<Out<'analytics.deleteExpense'>> {
    await this.analytics.deleteExpense(ctx.businessId, input.id)
    return { ok: true }
  }

  /* ---------------------------------------------------- insights & reports ---- */

  @Endpoint('analytics.insights')
  insights(@Ctx() ctx: AuthContext): Promise<Out<'analytics.insights'>> {
    return this.reports.latestInsights(ctx.businessId)
  }

  @Requires('business:manage')
  @Endpoint('analytics.generateInsights')
  async generateInsights(@Ctx() ctx: AuthContext, @Input() input: In<'analytics.generateInsights'>): Promise<Out<'analytics.generateInsights'>> {
    await this.limits.ai(ctx.businessId)
    return this.reports.insights(ctx.businessId, input.range)
  }

  @Endpoint('reports.list')
  list(@Ctx() ctx: AuthContext): Promise<Out<'reports.list'>> {
    return this.reports.list(ctx.businessId)
  }

  @Endpoint('reports.get')
  get(@Ctx() ctx: AuthContext, @Input() input: In<'reports.get'>): Promise<Out<'reports.get'>> {
    return this.reports.get(ctx.businessId, input.id)
  }

  @Requires('business:manage')
  @Endpoint('reports.generate')
  async generate(@Ctx() ctx: AuthContext, @Input() input: In<'reports.generate'>): Promise<Out<'reports.generate'>> {
    await this.limits.ai(ctx.businessId)
    return this.reports.generate(ctx.businessId, input.kind, input.range)
  }

  @Requires('business:read')
  @Endpoint('reports.export')
  async exportSaved(@Ctx() ctx: AuthContext, @Input() input: In<'reports.export'>): Promise<StreamableFile> {
    return file(await exportReport(await this.reports.get(ctx.businessId, input.id), input.format, await this.businessName(ctx.businessId)))
  }

  @Requires('business:manage')
  @Endpoint('reports.delete')
  async remove(@Ctx() ctx: AuthContext, @Input() input: In<'reports.delete'>): Promise<Out<'reports.delete'>> {
    await this.reports.remove(ctx.businessId, input.id)
    return { ok: true }
  }

  /* ------------------------------------------------------------- assistant ---- */

  @Endpoint('assistant.threads')
  threads(@Ctx() ctx: AuthContext): Promise<Out<'assistant.threads'>> {
    return this.assistant.threads(ctx.businessId, ctx.userId)
  }

  @Endpoint('assistant.messages')
  messages(@Ctx() ctx: AuthContext, @Input() input: In<'assistant.messages'>): Promise<Out<'assistant.messages'>> {
    return this.assistant.messages(ctx.businessId, ctx.userId, input.id)
  }

  @Requires('business:manage')
  @Endpoint('assistant.ask')
  async ask(@Ctx() ctx: AuthContext, @Input() input: In<'assistant.ask'>): Promise<Out<'assistant.ask'>> {
    await this.limits.ai(ctx.businessId)
    return this.assistant.ask(ctx.businessId, ctx.userId, input.threadId, input.question)
  }

  @Requires('business:manage')
  @Endpoint('assistant.deleteThread')
  async deleteThread(@Ctx() ctx: AuthContext, @Input() input: In<'assistant.deleteThread'>): Promise<Out<'assistant.deleteThread'>> {
    await this.assistant.remove(ctx.businessId, ctx.userId, input.id)
    return { ok: true }
  }
}
