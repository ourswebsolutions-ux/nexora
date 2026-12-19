import { Inject, Injectable } from '@nestjs/common'
import { money } from '../automations/conditions'
import { localParts, safeZone, withinHours } from '../automations/time'
import { PrismaService } from '../core/providers'
import { samePhone } from '../messaging/phone'
import { SettingsService } from '../settings/settings.service'
import { asciiDigits } from './grounding'
import { KnowledgeService } from './knowledge.service'
import { rank } from './search'

/** One record the AI may use, with a short id it cites and a label the owner sees. */
export interface Fact {
  id: string
  label: string
  text: string
}

export interface SupportFacts {
  store: { name: string; currency: string; timezone: string; open: boolean; now: string }
  business: Fact[]
  knowledge: Fact[]
  /** The owner's notes on handling support: followed by the AI, never offered to customers as a fact or source. */
  guidance: Fact[]
  products: Fact[]
  orders: Fact[]
  /** The customer's own orders, when known. */
  orderIds: string[]
  /** The customer proved an order is theirs or the platform verified their number. */
  identified: boolean
}

const PAYMENT: Record<string, string> = {
  PAID: 'paid',
  PENDING: 'payment not received yet',
  AUTHORIZED: 'payment authorised',
  PARTIALLY_PAID: 'partly paid',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partly refunded',
  VOIDED: 'payment cancelled',
  EXPIRED: 'payment expired'
}
const SHIPPING: Record<string, string> = {
  unfulfilled: 'not shipped yet',
  label_created: 'being prepared for shipping',
  fulfilled: 'shipped',
  in_transit: 'on its way',
  delivered: 'delivered',
  returned: 'returned'
}

/**
 * Looks up what the AI may tell one customer: the owner's knowledge, products as they are in the
 * store right now, and that customer's own orders. An order is only included when the customer is
 * known to be its buyer: WhatsApp verified the phone number on the order, or they gave the order
 * number together with the e-mail address or phone number used for it.
 */
@Injectable()
export class SupportContextService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(KnowledgeService) private readonly knowledge: KnowledgeService
  ) {}

  async load(businessId: string, input: { query: string; conversationId: string | null }): Promise<SupportFacts> {
    const b = await this.db.business.findUniqueOrThrow({ where: { id: businessId }, select: { name: true, currency: true, timezone: true } })
    const tz = safeZone(b.timezone)
    const hours = (await this.settings.get(businessId, 'automations.settings')).businessHours
    const now = localParts(tz)
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const store = await this.db.store.findFirst({ where: { businessId }, orderBy: { createdAt: 'desc' }, select: { name: true, url: true } })
    const [passages, products, orders] = await Promise.all([this.knowledge.select(businessId, input.query), this.products(businessId, input.query, b.currency), this.orders(businessId, input.conversationId)])
    const open = withinHours(hours, tz)
    const business: Fact[] = [
      {
        id: 'B1',
        label: 'Business details',
        text: [
          `Store name: ${b.name}`,
          store?.url ? `Website: ${store.url}` : '',
          `Currency: ${b.currency}`,
          hours.days.length ? `The team answers ${hours.from}–${hours.to} on ${hours.days.map((d) => days[d]).join(', ')} (${tz}).` : '',
          `Now: ${days[now.weekday]} ${now.date} ${now.time}; the team is ${open ? 'available' : 'not available'} right now.`
        ]
          .filter(Boolean)
          .join('\n')
      }
    ]
    return {
      store: { name: b.name, currency: b.currency, timezone: tz, open, now: `${now.date} ${now.time}` },
      business,
      knowledge: passages.filter((p) => p.kind !== 'support').map((p, i) => ({ id: `K${i + 1}`, label: p.title, text: p.text })),
      guidance: passages.filter((p) => p.kind === 'support').map((p, i) => ({ id: `G${i + 1}`, label: p.title, text: p.text })),
      products,
      orders: orders.map((o, i) => ({ id: `O${i + 1}`, label: `Order ${o.number}`, text: o.text })),
      orderIds: orders.map((o) => o.id),
      identified: orders.length > 0
    }
  }

  /** Active products that match the question, with today's price and availability. */
  async products(businessId: string, query: string, currency: string, limit = 8): Promise<Fact[]> {
    const rows = await this.db.product.findMany({
      where: { businessId, status: 'active' },
      select: { id: true, title: true, productType: true, description: true, url: true, variants: { select: { title: true, sku: true, price: true, available: true }, orderBy: { id: 'asc' }, take: 60 } },
      orderBy: { updatedAt: 'desc' },
      take: 3000
    })
    const hits = rank(query, rows, (p) => ({ title: `${p.title} ${p.productType}`, body: `${(p.description ?? '').slice(0, 1500)} ${p.variants.map((v) => `${v.title} ${v.sku ?? ''}`).join(' ')}` }), limit)
    return hits.map(({ item: p }, i) => {
      const single = p.variants.length === 1
      const lines = p.variants.slice(0, 25).map((v) => `${single || v.title === 'Default Title' ? 'Price' : `${v.title}: price`} ${money(Number(v.price), currency)}, ${stockText(v.available)}`)
      return {
        id: `P${i + 1}`,
        label: p.title,
        text: [`Product: ${p.title}`, p.productType ? `Type: ${p.productType}` : '', ...lines, p.variants.length > 25 ? 'More options exist that are not listed here.' : '', p.url ? `Link: ${p.url}` : '', p.description ? `Description: ${p.description.slice(0, 700)}` : ''].filter(Boolean).join('\n')
      }
    })
  }

  /** The customer's own recent orders, without addresses, e-mails or phone numbers. */
  private async orders(businessId: string, conversationId: string | null): Promise<{ id: string; number: string; text: string }[]> {
    if (!conversationId) return []
    const ids = await this.ownOrderIds(businessId, conversationId)
    if (!ids.length) return []
    const rows = await this.db.order.findMany({
      where: { businessId, id: { in: ids } },
      include: { items: { select: { title: true, variantTitle: true, quantity: true, currentQuantity: true } }, fulfillments: { select: { carrier: true, trackingNumber: true, trackingUrl: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } } },
      orderBy: { placedAt: 'desc' },
      take: 5
    })
    return rows.map((o) => {
      const f = o.fulfillments.find((x) => x.trackingNumber || x.trackingUrl)
      return {
        id: o.id,
        number: o.number,
        text: [
          `Order ${o.number}, placed ${o.placedAt.toISOString().slice(0, 10)}, total ${money(Number(o.total), o.currency)}`,
          `Items: ${o.items.map((i) => `${i.quantity} × ${i.title}${i.variantTitle && i.variantTitle !== 'Default Title' ? ` (${i.variantTitle})` : ''}`).join('; ')}`,
          o.cancelledAt ? `Status: cancelled on ${o.cancelledAt.toISOString().slice(0, 10)}` : `Status: ${SHIPPING[o.fulfillment] ?? o.fulfillment}`,
          `Payment: ${o.paymentMethod === 'cod' ? 'cash on delivery' : 'online'}, ${PAYMENT[o.financialStatus] ?? 'state not known'}`,
          o.refunded !== null && Number(o.refunded) > 0 ? `Refunded so far: ${money(Number(o.refunded), o.currency)}` : '',
          f ? `Tracking: ${[f.carrier, f.trackingNumber, f.trackingUrl].filter(Boolean).join(' ')}` : o.cancelledAt ? '' : 'Tracking: none yet'
        ]
          .filter(Boolean)
          .join('\n')
      }
    })
  }

  /** Orders this customer is known to have placed. */
  async ownOrderIds(businessId: string, conversationId: string): Promise<string[]> {
    const conv = await this.db.conversation.findFirst({
      where: { id: conversationId, businessId },
      select: { orderId: true, contactId: true, channel: { select: { kind: true } }, contact: { select: { customerId: true, identities: { select: { channelKind: true, externalId: true } } } } }
    })
    if (!conv) return []
    const ids = new Set<string>()
    if (conv.orderId) ids.add(conv.orderId)
    for (const id of conv.contact.identities) {
      if (id.channelKind !== 'wa_baileys' && id.channelKind !== 'wa_cloud') continue
      if (!/^\d{7,15}$/.test(id.externalId)) continue
      // Narrow by the last digits in the database, decide on the whole number here.
      const tail = id.externalId.slice(-7)
      const candidates = await this.db.order.findMany({ where: { businessId, isTest: false, OR: [{ phone: { endsWith: tail } }, { customer: { phone: { endsWith: tail } } }] }, select: { id: true, phone: true, customer: { select: { phone: true } } }, orderBy: { placedAt: 'desc' }, take: 50 })
      for (const o of candidates) if (samePhone(id.externalId, o.phone) || samePhone(id.externalId, o.customer?.phone ?? null)) ids.add(o.id)
    }
    if (!ids.size) for (const id of await this.provenOrders(businessId, conv.contactId)) ids.add(id)
    return [...ids]
  }

  /**
   * Order numbers the customer wrote that they also proved: the e-mail address or phone number on
   * the order must be in their own messages from the last day.
   */
  private async provenOrders(businessId: string, contactId: string): Promise<string[]> {
    const rows = await this.db.message.findMany({ where: { businessId, direction: 'in', createdAt: { gte: new Date(Date.now() - 86_400_000) }, conversation: { contactId } }, select: { text: true }, orderBy: { createdAt: 'desc' }, take: 30 })
    const text = asciiDigits(rows.map((r) => r.text ?? '').join('\n')).toLowerCase()
    const numbers = [...new Set([...text.matchAll(/#?\b([a-z]{0,6}-?\d{3,12})\b/g)].map((m) => m[1]!))].slice(0, 15)
    if (!numbers.length) return []
    const emails = new Set([...text.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]*\w/g)].map((m) => m[0]))
    const phones = [...text.matchAll(/\+?\d[\d ()-]{7,18}\d/g)].map((m) => m[0].replace(/\D/g, '')).filter((d) => d.length >= 9)
    if (!emails.size && !phones.length) return []
    const orders = await this.db.order.findMany({ where: { businessId, isTest: false, number: { in: numbers.flatMap((n) => [n, `#${n}`]) } }, select: { id: true, email: true, phone: true, customer: { select: { email: true, phone: true } } }, take: 15 })
    return orders
      .filter((o) => {
        const mail = [o.email, o.customer?.email].some((e) => e && emails.has(e.toLowerCase()))
        const digits = [o.phone, o.customer?.phone].map((p) => p?.replace(/\D/g, '').replace(/^0+/, '') ?? '').filter((p) => p.length >= 8)
        return mail || digits.some((d) => phones.some((p) => p === d || p.replace(/^0+/, '') === d || (d.endsWith(p.replace(/^0+/, '')) && p.replace(/^0+/, '').length >= 9)))
      })
      .map((o) => o.id)
  }
}

function stockText(available: number | null): string {
  if (available === null) return 'availability not tracked'
  if (available <= 0) return 'out of stock'
  return available <= 5 ? `in stock, only ${available} left` : 'in stock'
}
