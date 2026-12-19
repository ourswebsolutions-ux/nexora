import { Inject, Injectable } from '@nestjs/common'
import type { OwnerEvent } from '@nexora/shared'
import { SupportService } from '../ai/support.service'
import { RecommendationsService } from '../ads/recommendations.service'
import { AdsService } from '../ads/ads.service'
import { cellText } from '../analytics/export'
import { rangeText, ReportsService, scheduledRange } from '../analytics/reports.service'
import { AppError } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { ORDER_DEPENDENTS } from '../integrations/shopify/shopify.service'
import { MessagingService, type SendResult } from '../messaging/messaging.service'
import { NotificationsService } from '../notifications/notifications.service'
import { SettingsService } from '../settings/settings.service'
import { BUTTONS, customerMessage } from './actions.text'
import { money, render, type Facts } from './conditions'
import type { EventContext } from './context.service'
import { OrderRepliesService } from './order-replies.service'
import { StepFailure, type StepAction, type StepOutcome, type StepParams } from './types'

export interface StepInput {
  stepId: string
  businessId: string
  action: StepAction
  params: StepParams
  /** The automation's or workflow's name. */
  title: string
  /** Catalog key or "workflow:<id>". */
  source: string
  /** A temporary failure won't be tried again after this. */
  lastAttempt: boolean
  context: EventContext
}

const REPORTS: Record<string, string> = {
  daily: 'Yesterday: {{orders_yesterday}} orders, {{revenue_yesterday}} in sales. Ads spent {{ad_spend_yesterday}}. {{pending_orders}} orders wait for confirmation.',
  weekly: 'Last 7 days: {{orders_last_week}} orders, {{revenue_last_week}} in sales. Ads spent {{ad_spend_last_week}} and brought {{ad_value_last_week}} (return {{roas_last_week}}×). {{pending_orders}} orders wait for confirmation.',
  ads: 'Yesterday your ads spent {{ad_spend_yesterday}} and brought {{ad_value_yesterday}} in sales (return {{roas_yesterday}}×).'
}

/** A report's text, from real figures (ContextService.schedule). */
export function reportBody(kind: string, vars: Facts): string {
  return render(REPORTS[kind] ?? REPORTS.daily!, vars)
}

/** Actions safe to repeat after an unexpected error: they only change NEXORA's own records, or are deduplicated. */
export const SAFE_TO_REPEAT = new Set<StepAction>(['notify_owner', 'flag_order', 'mark_no_response', 'risk_check', 'suggest_pause', 'report', 'ai_reply'])

/** Performs one automation step and says exactly what happened. */
@Injectable()
export class ActionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(RecommendationsService) private readonly recommendations: RecommendationsService,
    @Inject(AdsService) private readonly ads: AdsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(SupportService) private readonly support: SupportService,
    @Inject(OrderRepliesService) private readonly orderReplies: OrderRepliesService,
    @Inject(ReportsService) private readonly reports: ReportsService
  ) {}

  async execute(s: StepInput): Promise<StepOutcome> {
    const vars = s.context.vars
    switch (s.action) {
      case 'notify_owner':
        return this.notify(s, s.params.event ?? 'workflow_alert', render(s.params.title ?? s.title, vars), render(s.params.template ?? '', vars), s.params.force ?? !s.params.event)
      case 'confirm_order':
      case 'message_customer':
        return this.messageCustomer(s)
      case 'reply':
        return this.reply(s)
      case 'flag_order':
        return this.flag(s)
      case 'mark_no_response':
        return this.noResponse(s)
      case 'risk_check':
        return this.risk(s)
      case 'suggest_pause':
        return this.suggestPause(s)
      case 'pause_campaign':
        return this.pause(s)
      case 'budget_change':
        return this.budget(s)
      case 'report':
        return this.report(s)
      case 'ai_reply':
        return this.aiReply(s)
      case 'order_reply':
        return this.orderReply(s)
    }
  }

  private async notify(s: StepInput, event: OwnerEvent, title: string, body: string, force: boolean): Promise<StepOutcome> {
    // The step id keeps a retried step from notifying twice.
    const r = await this.notifications.notify({ businessId: s.businessId, event, title, body, href: s.params.href ?? s.context.href, dedupeKey: s.params.dedupeKey ?? `step:${s.stepId}`, force })
    if (!r.shown) return { status: 'skipped', summary: r.message }
    return { status: 'succeeded', summary: r.message, output: { whatsapp: r.whatsapp } }
  }

  private async messageCustomer(s: StepInput): Promise<StepOutcome> {
    const order = s.context.order
    if (!order) return { status: 'skipped', summary: 'This only works for an order’s own customer.' }
    const asking = s.action === 'confirm_order'
    const r = await this.messaging.sendToCustomer({
      businessId: s.businessId,
      phone: order.phone,
      name: order.customerName,
      text: customerMessage(s.params, s.context.vars),
      buttons: asking ? BUTTONS : undefined,
      idempotencyKey: s.params.intent ?? `step:${s.stepId}`,
      provider: s.params.provider,
      customerId: order.customerId,
      orderId: order.id
    })
    if (r.status === 'sent') {
      const what = s.params.kind === 'reminder' ? `Reminder ${s.params.n ?? 1} sent on WhatsApp` : asking ? 'Confirmation request sent on WhatsApp' : 'WhatsApp message sent'
      await this.db.$transaction(async (tx) => {
        if (asking) await tx.order.updateMany({ where: { id: order.id, confirmation: 'pending' }, data: { confirmation: 'awaiting_reply' } })
        await tx.orderEvent.create({ data: { orderId: order.id, kind: 'message', text: `${what} (${s.title})`.slice(0, 500) } })
        await this.events.publish(s.businessId, 'orders.changed', ORDER_DEPENDENTS, tx)
      })
      this.events.wake()
      return { status: 'succeeded', summary: `${what} to ${order.customerName || 'the customer'}.`, output: { messageId: r.messageId, via: r.via } }
    }
    return this.sendOutcome(s, r, asking && s.params.kind !== 'reminder')
  }

  private async sendOutcome(s: StepInput, r: Exclude<SendResult, { status: 'sent' }>, isConfirmation: boolean): Promise<StepOutcome> {
    if (r.status === 'skipped') return { status: 'skipped', summary: r.reason }
    if (r.retryable) throw new StepFailure(r.reason, true)
    if (isConfirmation && s.context.order) {
      await this.notifications.notify({
        businessId: s.businessId,
        event: 'confirmation_failed',
        title: r.inDoubt ? 'Confirmation may not have arrived' : 'Confirmation not delivered',
        body: r.inDoubt
          ? `NEXORA can’t tell whether the confirmation for order ${s.context.order.number} arrived, so it won’t send it again: ${r.reason}`
          : `The confirmation for order ${s.context.order.number} wasn’t delivered: ${r.reason}`,
        href: s.context.href,
        dedupeKey: `confirmation_failed:${s.context.order.id}`
      })
    }
    return { status: 'failed', summary: r.reason, retryable: false, inDoubt: r.inDoubt }
  }

  private async reply(s: StepInput): Promise<StepOutcome> {
    if (!s.context.conversationId) return { status: 'skipped', summary: 'There is no conversation to reply to.' }
    const r = await this.messaging.reply({ businessId: s.businessId, conversationId: s.context.conversationId, text: render(s.params.template ?? '', s.context.vars), idempotencyKey: s.params.intent ?? `step:${s.stepId}` })
    if (r.status === 'sent') return { status: 'succeeded', summary: 'Reply sent.', output: { messageId: r.messageId, via: r.via } }
    return this.sendOutcome(s, r, false)
  }

  private async aiReply(s: StepInput): Promise<StepOutcome> {
    const { conversationId, messageId } = s.context
    if (!conversationId || !messageId) return { status: 'skipped', summary: 'There is no message to answer.' }
    return this.support.autoReply({ businessId: s.businessId, conversationId, messageId, lastAttempt: s.lastAttempt })
  }

  private async orderReply(s: StepInput): Promise<StepOutcome> {
    const { conversationId, messageId, order } = s.context
    if (!conversationId || !messageId || !order || !s.params.reply) return { status: 'skipped', summary: 'The order no longer waits for an answer.' }
    return this.orderReplies.handle({ businessId: s.businessId, conversationId, messageId, orderId: order.id, reply: s.params.reply, text: String(s.context.facts['message.text'] ?? ''), onCancel: s.params.onCancel ?? 'notify', addressOn: s.params.addressOn ?? false })
  }

  private async flag(s: StepInput): Promise<StepOutcome> {
    const order = s.context.order
    if (!order) return { status: 'skipped', summary: 'Only orders can be flagged.' }
    const changed = await this.db.order.updateMany({ where: { id: order.id, isSuspicious: false }, data: { isSuspicious: true, risk: 'medium' } })
    if (!changed.count) return { status: 'skipped', summary: `Order ${order.number} was already flagged.` }
    await this.db.orderEvent.create({ data: { orderId: order.id, kind: 'note', text: `Flagged for review by “${s.title}”`.slice(0, 500) } })
    await this.events.publish(s.businessId, 'orders.changed', ORDER_DEPENDENTS)
    return { status: 'succeeded', summary: `Order ${order.number} flagged for review.` }
  }

  private async noResponse(s: StepInput): Promise<StepOutcome> {
    const order = s.context.order
    if (!order) return { status: 'skipped', summary: 'The order no longer exists.' }
    const changed = await this.db.order.updateMany({ where: { id: order.id, confirmation: 'awaiting_reply' }, data: { confirmation: 'no_response' } })
    if (!changed.count) return { status: 'skipped', summary: 'The customer already answered.' }
    await this.db.orderEvent.create({ data: { orderId: order.id, kind: 'status', text: 'Marked “No response” after the reminders' } })
    await this.events.publish(s.businessId, 'orders.changed', ORDER_DEPENDENTS)
    return { status: 'succeeded', summary: `Order ${order.number} marked “No response”.` }
  }

  /**
   * Duplicate: the same customer (or phone) ordered within the last 24 hours. Unusual: more than five
   * times the store's average order (with enough history), or cash on delivery without a phone number.
   */
  private async risk(s: StepInput): Promise<StepOutcome> {
    const ref = s.context.order
    if (!ref) return { status: 'skipped', summary: 'The order no longer exists.' }
    const o = await this.db.order.findUniqueOrThrow({ where: { id: ref.id } })
    const window = { gte: new Date(o.placedAt.getTime() - 86_400_000), lte: o.placedAt }
    const who = [o.customerId ? { customerId: o.customerId } : null, o.phone ? { phone: o.phone } : null].filter((x): x is NonNullable<typeof x> => !!x)
    const twin = who.length ? await this.db.order.findFirst({ where: { businessId: s.businessId, id: { not: o.id }, isTest: false, cancelledAt: null, placedAt: window, OR: who }, orderBy: { placedAt: 'asc' } }) : null
    const history = await this.db.order.aggregate({ where: { businessId: s.businessId, id: { not: o.id }, isTest: false, placedAt: { gte: new Date(o.placedAt.getTime() - 90 * 86_400_000), lt: o.placedAt } }, _avg: { total: true }, _count: true })
    const avg = Number(history._avg.total ?? 0)
    const reasons: string[] = []
    if (history._count >= 10 && avg > 0 && Number(o.total) > avg * 5) reasons.push(`its total is more than 5 times your average order (${money(avg, o.currency)})`)
    if (o.paymentMethod === 'cod' && !ref.phone) reasons.push('it is cash on delivery without a phone number')
    if (twin) reasons.unshift(`the same customer ordered ${twin.number} less than 24 hours earlier`)
    if (!reasons.length) return { status: 'succeeded', summary: `Order ${o.number}: nothing unusual found.` }
    await this.db.$transaction(async (tx) => {
      await tx.order.update({ where: { id: o.id }, data: { isDuplicate: !!twin, duplicateOfId: twin?.id ?? null, isSuspicious: reasons.length > (twin ? 1 : 0), risk: reasons.length > 1 ? 'high' : 'medium' } })
      await tx.orderEvent.create({ data: { orderId: o.id, kind: 'note', text: `Needs a look: ${reasons.join('; ')}`.slice(0, 500) } })
      await this.events.publish(s.businessId, 'orders.changed', ORDER_DEPENDENTS, tx)
    })
    this.events.wake()
    await this.notifications.notify({ businessId: s.businessId, event: 'suspicious_order', title: twin ? 'Possible duplicate order' : 'Unusual order', body: `Order ${o.number} needs a look: ${reasons.join('; ')}.`, href: s.context.href, dedupeKey: `risk:${o.id}` })
    return { status: 'succeeded', summary: `Order ${o.number} flagged: ${reasons.join('; ')}.` }
  }

  private campaignReason(s: StepInput): string {
    const v = s.context.vars as Facts
    return s.params.reason ?? `“${s.title}” found it spent ${v.spend_7d} in 7 days with ${v.purchases_7d} sales.`
  }

  private async suggestPause(s: StepInput): Promise<StepOutcome> {
    const campaignId = s.params.campaignId ?? s.context.facts['campaign.id'] ?? null
    const id = typeof campaignId === 'string' ? campaignId : null
    if (!id) return { status: 'skipped', summary: 'There is no campaign to pause.' }
    const reason = this.campaignReason(s)
    const r = await this.recommendations.suggest(s.businessId, { kind: 'pause', campaignId: id, reason, source: s.source })
    if (!r.created) return { status: 'skipped', summary: 'A pause is already suggested for this campaign.' }
    await this.notifications.notify({ businessId: s.businessId, event: 'poor_campaign', title: 'Ad performing poorly', body: `${r.title} is suggested on the Ads page: ${reason}`, href: '/ads/', dedupeKey: `poor:${id}:${String(s.context.facts.today ?? new Date().toISOString().slice(0, 10))}` })
    return { status: 'waiting_approval', summary: `Suggested on the Ads page: ${r.title}. Nothing changes until you approve it.` }
  }

  /** Pauses directly only when the owner chose automatic changes in their spending limits; otherwise suggests. */
  private async pause(s: StepInput): Promise<StepOutcome> {
    const guard = await this.settings.get(s.businessId, 'ads.spendGuard')
    if (guard.mode !== 'automatic') return this.suggestPause(s)
    const id = s.params.campaignId!
    try {
      const r = await this.ads.setStatus({ businessId: s.businessId, userId: null }, id, 'paused')
      await this.notifications.notify({ businessId: s.businessId, event: 'poor_campaign', title: 'Campaign paused', body: `NEXORA paused “${r.campaign.name}”: ${this.campaignReason(s)}`, href: '/ads/', dedupeKey: `paused:${id}:${String(s.context.facts.today ?? new Date().toISOString().slice(0, 10))}` })
      return { status: 'succeeded', summary: `Paused “${r.campaign.name}”. ${r.message}` }
    } catch (e) {
      if (e instanceof AppError && (e.status === 409 || e.status === 404)) return { status: 'skipped', summary: e.message }
      // Meta may have applied it before the error: never repeated automatically.
      return { status: 'failed', summary: e instanceof Error ? e.message : 'Meta didn’t confirm the pause.', retryable: false, inDoubt: true }
    }
  }

  /** Budget changes run by themselves only with automatic spending limits; the limits are checked again by AdsService. */
  private async budget(s: StepInput): Promise<StepOutcome> {
    const id = s.params.campaignId!
    const to = s.params.to!
    const c = await this.db.campaign.findFirst({ where: { id, businessId: s.businessId } })
    if (!c || c.dailyBudget === null || c.budgetLevel !== 'campaign') return { status: 'skipped', summary: 'This campaign’s daily budget can’t be changed from NEXORA.' }
    const from = Number(c.dailyBudget)
    if (Math.abs(from - to) < 0.01) return { status: 'skipped', summary: 'The budget is already at that amount.' }
    const kind = to > from ? 'increase_budget' : 'decrease_budget'
    const guard = await this.settings.get(s.businessId, 'ads.spendGuard')
    if (s.params.suggestOnly || guard.mode !== 'automatic') {
      const r = await this.recommendations.suggest(s.businessId, { kind, campaignId: id, to, reason: s.params.reason ?? '', source: s.source })
      return r.created ? { status: 'waiting_approval', summary: `Suggested on the Ads page: ${r.title}. Nothing changes until you approve it.` } : { status: 'skipped', summary: 'The same change is already suggested.' }
    }
    try {
      const r = await this.ads.update({ businessId: s.businessId, userId: null }, { id, dailyBudget: to })
      return { status: 'succeeded', summary: `“${c.name}”: daily budget ${from.toFixed(2)} → ${to.toFixed(2)}. ${r.message}` }
    } catch (e) {
      if (e instanceof AppError && (e.status === 409 || e.status === 404)) return { status: 'skipped', summary: e.message }
      return { status: 'failed', summary: e instanceof Error ? e.message : 'Meta didn’t confirm the change.', retryable: false, inDoubt: true }
    }
  }

  private async report(s: StepInput): Promise<StepOutcome> {
    const v = s.context.vars
    const kind = s.params.kind === 'ads' || s.params.kind === 'weekly' || s.params.kind === 'monthly' ? s.params.kind : 'daily'
    if (kind === 'ads' && !Number(s.context.facts['report.ad_spend_yesterday'] ?? 0)) return { status: 'skipped', summary: 'No ad spend yesterday, so there is nothing to report.' }
    const title = { ads: 'Daily ad results', daily: 'Daily summary', weekly: 'Weekly report', monthly: 'Monthly report' }[kind]
    const date = String(v.report_date ?? new Date().toISOString().slice(0, 10))
    const params: StepParams = { ...s.params, dedupeKey: `report:${kind}:${date}` }
    if (kind === 'ads') return this.notify({ ...s, params }, 'daily_summary', title, reportBody(kind, v), true)
    const r = await this.reports.generate(s.businessId, kind, scheduledRange(kind, date), 'schedule')
    const figure = (label: string) => {
      const f = r.sections.flatMap((x) => x.figures).find((x) => x.label === label)
      return f ? cellText(f.value, f.type, r.currency) : '–'
    }
    const body = kind === 'monthly' ? `${rangeText(r.range)}: ${figure('Orders')} orders, ${figure('Sales')} in sales. Net profit: ${figure('Net profit') === '–' ? 'not calculated, costs are missing' : figure('Net profit')}. The full report is ready.` : reportBody(kind, v)
    const done = await this.notify({ ...s, params: { ...params, href: `/reports/?id=${r.id}` } }, 'daily_summary', title, body, kind !== 'daily')
    return done.status === 'skipped' ? { status: 'succeeded', summary: 'The report was saved. You switched its notification off.' } : done
  }

}
