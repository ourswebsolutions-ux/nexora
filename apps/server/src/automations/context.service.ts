import { Inject, Injectable } from '@nestjs/common'
import { integrationDef, type IntegrationKind, type TriggerType } from '@nexora/shared'
import { SupportContextService } from '../ai/support-context.service'
import { PrismaService } from '../core/providers'
import { SettingsService } from '../settings/settings.service'
import { money, type Facts } from './conditions'
import { orderReply, type OrderReply } from './order-replies'
import { addDays, localParts, safeZone, withinHours, zonedTime } from './time'
import type { EngineEvent, EngineEventType } from './types'

export interface EventContext {
  /** Condition fields (catalog/workflows TRIGGERS) plus internal facts the built-in automations use. */
  facts: Facts
  /** Message variables. */
  vars: Facts
  /** What it is about, for history: "Order #1042". */
  label: string | null
  /** Where the owner can look at it. */
  href: string | null
  order?: { id: string; phone: string | null; customerName: string; customerId: string | null; number: string }
  conversationId?: string
  messageId?: string
  timezone: string
  currency: string
}

const round2 = (n: number) => Math.round(n * 100) / 100
const SHIPPED = new Set(['fulfilled', 'in_transit'])

/**
 * Loads what automations know about an event, fresh from the database every time, so a step that
 * runs hours later sees the order as it is now (e.g. already confirmed or cancelled).
 */
@Injectable()
export class ContextService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SupportContextService) private readonly customers: SupportContextService
  ) {}

  async load(e: Pick<EngineEvent, 'businessId' | 'type' | 'subjectId' | 'payload'>, now = new Date()): Promise<EventContext | null> {
    const b = await this.db.business.findUniqueOrThrow({ where: { id: e.businessId }, select: { name: true, timezone: true, currency: true } })
    const tz = safeZone(b.timezone)
    const hours = (await this.settings.get(e.businessId, 'automations.settings')).businessHours
    const base: EventContext = {
      facts: { 'time.business_hours': withinHours(hours, tz, now), today: localParts(tz, now).date },
      vars: { store_name: b.name },
      label: null,
      href: null,
      timezone: tz,
      currency: b.currency
    }
    const type = e.type as EngineEventType
    if (type.startsWith('order.')) return this.order(e.businessId, e.subjectId, base)
    if (type === 'stock.low') return this.stock(e.businessId, e.subjectId, base)
    if (type === 'campaign.results') return this.campaign(e.businessId, e.subjectId, base, now)
    if (type === 'ads.synced') return this.spend(e.businessId, base, now)
    if (type === 'integration.problem') {
      const p = e.payload as { name?: string; problem?: string }
      Object.assign(base.facts, { 'integration.name': p.name ?? '' })
      Object.assign(base.vars, { integration: p.name ?? '', problem: p.problem ?? '' })
      base.label = p.name ?? null
      base.href = '/settings/integrations/'
      return base
    }
    if (type === 'message.received') return this.message(e.businessId, e.payload, base)
    if (type === 'schedule.daily' || type === 'schedule.weekly') return this.schedule(e.businessId, base, now)
    return base
  }

  private async order(businessId: string, id: string | null, c: EventContext): Promise<EventContext | null> {
    if (!id) return null
    const o = await this.db.order.findFirst({
      where: { id, businessId },
      include: { store: { select: { name: true } }, customer: { select: { phone: true } }, fulfillments: { select: { carrier: true, trackingNumber: true, trackingUrl: true, status: true } } }
    })
    if (!o) return null
    const earlier = o.customerId ? await this.db.order.count({ where: { businessId, customerId: o.customerId, placedAt: { lt: o.placedAt }, id: { not: o.id } } }) : 0
    const address = (o.shippingAddress ?? {}) as { countryCode?: string }
    const phone = o.phone ?? o.customer?.phone ?? null
    const f = o.fulfillments.find((x) => x.trackingNumber || x.trackingUrl) ?? o.fulfillments[0]
    const name = o.customerName || 'there'
    Object.assign(c.facts, {
      'order.total': Number(o.total),
      'order.payment': o.paymentMethod,
      'order.items': o.itemsCount,
      'order.country': address.countryCode ?? '',
      'order.is_test': o.isTest,
      'order.has_phone': !!phone,
      'customer.orders': earlier,
      'order.carrier': f?.carrier ?? '',
      // Internal: the order as it is now.
      'order.cancelled': !!o.cancelledAt,
      'order.confirmation': o.confirmation,
      'order.fulfillment': o.fulfillment,
      'order.shipped': SHIPPED.has(o.fulfillment) || o.fulfillment === 'delivered',
      'order.flagged': o.isSuspicious || o.isDuplicate,
      'order.financial': o.financialStatus
    })
    Object.assign(c.vars, {
      customer_name: o.customerName,
      customer_first_name: name.split(/\s+/)[0] ?? name,
      order_number: o.number,
      order_total: money(Number(o.total), o.currency),
      store_name: o.store.name || c.vars.store_name,
      tracking_url: f?.trackingUrl ?? '',
      tracking_number: f?.trackingNumber ?? '',
      carrier: f?.carrier ?? ''
    })
    c.label = `Order ${o.number}`
    c.href = `/orders/?id=${o.id}`
    c.order = { id: o.id, phone, customerName: o.customerName, customerId: o.customerId, number: o.number }
    return c
  }

  private async stock(businessId: string, id: string | null, c: EventContext): Promise<EventContext | null> {
    if (!id) return null
    const v = await this.db.variant.findFirst({ where: { id, product: { businessId } }, include: { product: { select: { title: true, id: true } } } })
    if (!v) return null
    const product = v.title && v.title !== 'Default Title' ? `${v.product.title} (${v.title})` : v.product.title
    Object.assign(c.facts, { 'stock.available': v.available, 'product.title': v.product.title })
    Object.assign(c.vars, { product, available: v.available ?? 0 })
    c.label = product
    c.href = null
    return c
  }

  /** Campaign results in the ad account's days (business time zone): today and the last 7 days. */
  private async campaign(businessId: string, id: string | null, c: EventContext, now: Date): Promise<EventContext | null> {
    if (!id) return null
    const camp = await this.db.campaign.findFirst({ where: { id, businessId }, include: { adAccount: { select: { currency: true } } } })
    if (!camp) return null
    const today = localParts(c.timezone, now).date
    const rows = await this.db.insightDaily.findMany({ where: { businessId, level: 'campaign', entityId: camp.externalId, date: { gte: new Date(`${addDays(today, -6)}T00:00:00Z`) } } })
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0)
    const todayRows = rows.filter((r) => r.date.toISOString().slice(0, 10) === today)
    const spendToday = round2(todayRows.reduce((s, r) => s + Number(r.spend), 0))
    const spend7 = round2(sum((r) => Number(r.spend)))
    const value7 = round2(sum((r) => Number(r.purchaseValue)))
    const purchases7 = sum((r) => r.purchases)
    const impressions = sum((r) => r.impressions)
    const clicks = sum((r) => r.clicks)
    const roas = spend7 > 0 ? round2(value7 / spend7) : null
    const currency = camp.adAccount.currency || c.currency
    Object.assign(c.facts, {
      'campaign.spend_today': spendToday,
      'campaign.spend_7d': spend7,
      'campaign.purchases_7d': purchases7,
      'campaign.roas_7d': roas,
      'campaign.ctr_7d': impressions ? round2((clicks / impressions) * 100) : null,
      'campaign.name': camp.name,
      // Internal
      'campaign.id': camp.id,
      'campaign.status': camp.status,
      'campaign.daily_budget': camp.dailyBudget === null ? null : Number(camp.dailyBudget),
      'campaign.budget_level': camp.budgetLevel,
      'campaign.days_running': camp.startTime ? Math.floor((now.getTime() - camp.startTime.getTime()) / 86_400_000) : null
    })
    Object.assign(c.vars, {
      campaign: camp.name,
      spend_today: money(spendToday, currency),
      spend_7d: money(spend7, currency),
      purchases_7d: purchases7,
      roas_7d: roas === null ? '–' : roas.toFixed(2)
    })
    c.label = `Campaign “${camp.name}”`
    c.href = '/ads/'
    c.currency = currency
    return c
  }

  /** Spend today and this month for the connected ad account, against the owner's limits. */
  private async spend(businessId: string, c: EventContext, now: Date): Promise<EventContext> {
    const today = localParts(c.timezone, now).date
    const account = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'meta_ads' } }, select: { settings: true } })
    const accountId = (account?.settings as Record<string, string> | null)?.adAccountId?.replace(/^act_/, '')
    const acc = accountId ? await this.db.metaAdAccount.findUnique({ where: { businessId_externalId: { businessId, externalId: accountId } }, include: { campaigns: { select: { externalId: true } } } }) : null
    const ids = acc?.campaigns.map((x) => x.externalId) ?? []
    const total = async (from: string) =>
      ids.length ? round2(Number((await this.db.insightDaily.aggregate({ where: { businessId, level: 'campaign', entityId: { in: ids }, date: { gte: new Date(`${from}T00:00:00Z`) } }, _sum: { spend: true } }))._sum.spend ?? 0)) : 0
    const currency = acc?.currency || c.currency
    const spendToday = await total(today)
    const spendMonth = await total(`${today.slice(0, 7)}-01`)
    Object.assign(c.facts, { 'spend.today': spendToday, 'spend.month': spendMonth })
    Object.assign(c.vars, { spend_today: money(spendToday, currency), spend_month: money(spendMonth, currency) })
    c.currency = currency
    c.href = '/ads/'
    return c
  }

  private async message(businessId: string, payload: Record<string, unknown>, c: EventContext): Promise<EventContext | null> {
    const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : null
    if (!conversationId) return null
    const conv = await this.db.conversation.findFirst({ where: { id: conversationId, businessId }, include: { contact: { select: { name: true } }, channel: { select: { kind: true } } } })
    if (!conv) return null
    const text = typeof payload.text === 'string' ? payload.text : ''
    const reply = await this.orderReply(businessId, conv, typeof payload.messageId === 'string' ? payload.messageId : null, text)
    // The order's own facts and variables, so the answer can be acted on.
    if (reply) await this.order(businessId, reply.orderId, c)
    const channel = conv.channel.kind === 'messenger' ? 'messenger' : conv.channel.kind === 'instagram' ? 'instagram' : 'whatsapp'
    Object.assign(c.facts, { 'message.channel': channel, 'message.text': text, 'message.first': payload.first === true, 'message.order_reply': reply?.reply ?? null })
    Object.assign(c.vars, { customer_name: conv.contact.name })
    c.label = `Message from ${conv.contact.name}`
    c.href = `/inbox/?id=${conv.id}`
    c.conversationId = conv.id
    if (typeof payload.messageId === 'string') c.messageId = payload.messageId
    return c
  }

  /**
   * Whether this message answers an order confirmation, and for which order: one that was asked
   * about in this conversation and still waits. With several waiting, the customer has to name one.
   */
  private async orderReply(businessId: string, conv: { id: string; awaiting: unknown; channel: { kind: string } }, messageId: string | null, text: string): Promise<{ reply: OrderReply; orderId: string } | null> {
    if (!text || !messageId) return null
    const awaiting = conv.awaiting as { kind?: string; orderId?: string; at?: string } | null
    const awaitingAddress = awaiting?.kind === 'address' && Date.now() - Date.parse(awaiting.at ?? '') < 86_400_000
    const message = await this.db.message.findFirst({ where: { id: messageId, businessId }, select: { createdAt: true } })
    if (!message) return null
    const asked = await this.db.message.findFirst({ where: { conversationId: conv.id, direction: 'out', status: { notIn: ['failed', 'queued'] }, createdAt: { lte: message.createdAt } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { author: true, content: true } })
    const justAsked = asked?.author === 'system' && Array.isArray((asked.content as { buttons?: unknown } | null)?.buttons)
    const reply = orderReply(text, { justAsked, awaitingAddress })
    if (!reply) return null
    if (reply === 'address_text' && awaiting?.orderId) return { reply, orderId: awaiting.orderId }
    const ids = await this.customers.ownOrderIds(businessId, conv.id)
    const waiting = await this.db.order.findMany({ where: { id: { in: ids }, businessId, cancelledAt: null, confirmation: { in: ['awaiting_reply', 'no_response'] } }, orderBy: { placedAt: 'desc' }, select: { id: true, number: true }, take: 10 })
    const named = waiting.filter((o) => new RegExp(`(?<![\\w])#?${o.number.replace(/^#/, '').replace(/[^\w-]/g, '')}(?![\\w])`, 'i').test(text))
    const one = named.length === 1 ? named[0] : waiting.length === 1 ? waiting[0] : undefined
    return one ? { reply, orderId: one.id } : null
  }

  /** Figures for scheduled workflows and reports, from NEXORA's own records (business days). */
  async schedule(businessId: string, c: EventContext, now: Date): Promise<EventContext> {
    const today = localParts(c.timezone, now).date
    const day = (d: string) => zonedTime(c.timezone, d, '00:00')
    const figures = async (from: string, to: string) => {
      const orders = await this.db.order.aggregate({ where: { businessId, isTest: false, cancelledAt: null, placedAt: { gte: day(from), lt: day(to) } }, _count: true, _sum: { total: true } })
      const ads = await this.db.insightDaily.aggregate({ where: { businessId, level: 'campaign', date: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${to}T00:00:00Z`) } }, _sum: { spend: true, purchaseValue: true } })
      return { orders: orders._count, revenue: Number(orders._sum.total ?? 0), adSpend: Number(ads._sum.spend ?? 0), adValue: Number(ads._sum.purchaseValue ?? 0) }
    }
    const y = await figures(addDays(today, -1), today)
    const w = await figures(addDays(today, -7), today)
    const pending = await this.db.order.count({ where: { businessId, isTest: false, cancelledAt: null, confirmation: { in: ['pending', 'awaiting_reply'] } } })
    Object.assign(c.facts, { 'report.orders_yesterday': y.orders, 'report.orders_last_week': w.orders, 'report.ad_spend_yesterday': y.adSpend, 'report.ad_value_yesterday': y.adValue })
    Object.assign(c.vars, {
      orders_yesterday: y.orders,
      revenue_yesterday: money(y.revenue, c.currency),
      ad_spend_yesterday: money(y.adSpend, c.currency),
      orders_last_week: w.orders,
      revenue_last_week: money(w.revenue, c.currency),
      ad_spend_last_week: money(w.adSpend, c.currency),
      pending_orders: pending,
      report_date: today,
      ad_value_yesterday: money(y.adValue, c.currency),
      roas_yesterday: y.adSpend > 0 ? (y.adValue / y.adSpend).toFixed(2) : '–',
      ad_value_last_week: money(w.adValue, c.currency),
      roas_last_week: w.adSpend > 0 ? (w.adValue / w.adSpend).toFixed(2) : '–'
    })
    c.label = 'Scheduled'
    c.href = '/'
    return c
  }

  /**
   * The most recent real record a trigger could fire for, used by "Test" (nothing is sent).
   * Null when there is none yet.
   */
  async sample(businessId: string, type: TriggerType | 'ads.synced'): Promise<{ subjectId: string | null; payload: Record<string, unknown> } | null> {
    const latestOrder = async (where: object) => (await this.db.order.findFirst({ where: { businessId, ...where }, orderBy: { placedAt: 'desc' }, select: { id: true } }))?.id ?? null
    switch (type) {
      case 'order.created':
        return wrap(await latestOrder({}))
      case 'order.paid':
        return wrap(await latestOrder({ financialStatus: 'PAID' }))
      case 'order.cancelled':
        return wrap(await latestOrder({ cancelledAt: { not: null } }))
      case 'order.shipped':
        return wrap(await latestOrder({ fulfillment: { in: ['fulfilled', 'in_transit'] } }))
      case 'order.delivered':
        return wrap(await latestOrder({ fulfillment: 'delivered' }))
      case 'stock.low': {
        const v = await this.db.variant.findFirst({ where: { product: { businessId, status: 'active' }, available: { not: null } }, orderBy: { available: 'asc' }, select: { id: true } })
        return wrap(v?.id ?? null)
      }
      case 'campaign.results': {
        const camp = await this.db.campaign.findFirst({ where: { businessId, status: { in: ['active', 'in_review'] } }, orderBy: { updatedAt: 'desc' }, select: { id: true } })
        return wrap(camp?.id ?? (await this.db.campaign.findFirst({ where: { businessId }, orderBy: { updatedAt: 'desc' }, select: { id: true } }))?.id ?? null)
      }
      case 'integration.problem': {
        const i = await this.db.integration.findFirst({ where: { businessId, status: 'error' }, select: { kind: true, lastError: true } })
        return i ? { subjectId: i.kind, payload: { kind: i.kind, name: integrationDef(i.kind as IntegrationKind).name, problem: i.lastError ?? '' } } : null
      }
      case 'message.received': {
        const m = await this.db.message.findFirst({ where: { businessId, direction: 'in' }, orderBy: { createdAt: 'desc' }, select: { id: true, conversationId: true, text: true } })
        return m ? { subjectId: m.conversationId, payload: { conversationId: m.conversationId, messageId: m.id, text: m.text ?? '', first: false } } : null
      }
      default:
        return { subjectId: null, payload: {} }
    }
  }
}

function wrap(id: string | null): { subjectId: string; payload: Record<string, unknown> } | null {
  return id ? { subjectId: id, payload: {} } : null
}
