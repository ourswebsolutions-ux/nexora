/**
 * Deterministic sample business for development ("Lumen Home", fictional).
 * Phone numbers use ranges reserved for fiction (UK 07700 900xxx, US 555-01xx).
 * Every figure the dashboard shows is computed from these records, never hard-coded.
 */
import {
  AUTOMATIONS,
  DEFAULT_MODEL,
  INTEGRATIONS,
  OWNER_EVENTS,
  estimateCost,
  type AiRequestLog,
  type AppNotification,
  type AssistantMessage,
  type AssistantThread,
  type AutomationRun,
  type AutomationSettings,
  type AutomationState,
  type BaileysAccount,
  type Business,
  type Conversation,
  type CostSettings,
  type Expense,
  type Insights,
  type Integration,
  type IntegrationKind,
  type KnowledgeItem,
  type MediaAsset,
  type Message,
  type Order,
  type OrderFlag,
  type OwnerNotificationSettings,
  type Preferences,
  type Recommendation,
  type Report,
  type SessionInfo,
  type SpendGuard,
  type SupportSettings,
  type WhatsAppRouting,
  type Workflow
} from '@nexora/shared'

export interface MockProduct {
  id: string
  title: string
  price: number
  /** "Cost per item" in Shopify; null when it wasn't entered there. */
  cost: number | null
  /** Cost the owner entered in NEXORA. */
  ownerCost: number | null
  available: number
  color: string
}

export interface MockCampaign {
  id: string
  name: string
  objective: 'sales' | 'traffic' | 'engagement' | 'leads' | 'awareness'
  status: 'active' | 'paused' | 'in_review' | 'draft' | 'ended' | 'error'
  dailyBudget: number
  startedAt: string | null
  endsAt: string | null
}

export interface MockInsight {
  campaignId: string
  date: string
  spend: number
  impressions: number
  clicks: number
  purchases: number
  revenue: number
}

export interface MockDb {
  version: 5
  createdAt: string
  owner: { name: string; email: string; passwordHash: string } | null
  authenticated: boolean
  business: Business
  preferences: Preferences
  products: MockProduct[]
  orders: Order[]
  campaigns: MockCampaign[]
  insights: MockInsight[]
  recommendations: Recommendation[]
  guard: SpendGuard
  media: MediaAsset[]
  conversations: Conversation[]
  messages: Record<string, Message[]>
  knowledge: KnowledgeItem[]
  support: SupportSettings
  automations: AutomationState[]
  runs: AutomationRun[]
  workflows: Workflow[]
  automationSettings: AutomationSettings
  integrations: Integration[]
  baileys: BaileysAccount[]
  pairing: Record<string, number>
  routing: WhatsAppRouting
  notificationSettings: OwnerNotificationSettings
  notifications: AppNotification[]
  sessions: SessionInfo[]
  costs: CostSettings
  expenses: Expense[]
  insightsCard: Insights | null
  reports: Report[]
  threads: (AssistantThread & { messages: AssistantMessage[] })[]
  aiLog: AiRequestLog[]
}

/* ------------------------------------------------------------- helpers ---- */

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const round2 = (n: number) => Math.round(n * 100) / 100

export function dayKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function daysAgo(n: number, from = new Date()): Date {
  const d = new Date(from)
  d.setDate(d.getDate() - n)
  return d
}

const FIRST = ['Amelia', 'Noah', 'Sofia', 'Liam', 'Hana', 'Mateo', 'Chloé', 'Omar', 'Isla', 'Lucas', 'Aisha', 'Elias', 'Mia', 'Arjun', 'Freya', 'Leo', 'Yara', 'Hugo', 'Nora', 'Kenji', 'Zara', 'Felix', 'Ines', 'Theo', 'Layla', 'Ravi', 'Elena', 'Jonas', 'Maya', 'Samuel']
const LAST = ['Clarke', 'Bennett', 'Rossi', 'Novak', 'Tanaka', 'García', 'Dubois', 'Haddad', 'Murray', 'Silva', 'Khan', 'Lindqvist', 'Fischer', 'Patel', 'Walsh', 'Moreau', 'Nasser', 'Laurent', 'Berg', 'Sato', 'Malik', 'Hart', 'Costa', 'Evans', 'Aziz', 'Shah', 'Petrova', 'Weber', 'Reyes', 'Okafor']
const CITIES: [string, string, string][] = [
  ['London', 'England', 'GB'],
  ['Manchester', 'England', 'GB'],
  ['Bristol', 'England', 'GB'],
  ['Edinburgh', 'Scotland', 'GB'],
  ['Leeds', 'England', 'GB'],
  ['Brighton', 'England', 'GB'],
  ['Cardiff', 'Wales', 'GB'],
  ['Glasgow', 'Scotland', 'GB']
]
const STREETS = ['Station Road', 'High Street', 'Church Lane', 'Park Avenue', 'Mill Road', 'Victoria Street', 'Queens Road', 'Green Lane']

const PRODUCTS: Omit<MockProduct, 'id' | 'ownerCost'>[] = [
  { title: 'Linen throw blanket', price: 64, cost: 21.5, available: 42, color: '#c9b79c' },
  { title: 'Stoneware mug set', price: 38, cost: 11.2, available: 88, color: '#7d8b8f' },
  { title: 'Oak serving board', price: 45, cost: 14.8, available: 27, color: '#a9825a' },
  { title: 'Ceramic table lamp', price: 89, cost: 33, available: 3, color: '#d8cfc4' },
  { title: 'Wool floor cushion', price: 72, cost: null, available: 19, color: '#8a6e5a' },
  { title: 'Glass carafe', price: 29, cost: 8.4, available: 64, color: '#b9d3d6' },
  { title: 'Cotton bath towels', price: 42, cost: 12.9, available: 120, color: '#e8e2d6' },
  { title: 'Rattan storage basket', price: 34, cost: null, available: 4, color: '#b8925e' },
  { title: 'Scented soy candle', price: 24, cost: 6.1, available: 150, color: '#efe4cf' },
  { title: 'Brass candle holders', price: 36, cost: 12.5, available: 31, color: '#c6a15b' },
  { title: 'Woven table runner', price: 32, cost: null, available: 22, color: '#9c8f7d' },
  { title: 'Terracotta planter', price: 27, cost: 7.9, available: 2, color: '#c27a54' }
]

const ukPhone = (n: number) => `+44 7700 900${String(n % 1000).padStart(3, '0')}`
const hint = (s: string) => `…${s}`

/* ---------------------------------------------------------------- seed ---- */

export function createSeed(now = new Date()): MockDb {
  const r = rng(20261209)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
  const iso = (d: Date) => d.toISOString()

  const products: MockProduct[] = PRODUCTS.map((p, i) => ({ ...p, id: `prod_${i + 1}`, ownerCost: null }))

  const customers = Array.from({ length: 240 }, (_, i) => {
    const name = `${pick(FIRST)} ${pick(LAST)}`
    const [city, province, country] = pick(CITIES)
    return {
      name,
      phone: ukPhone(100 + i * 3),
      email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`,
      address: {
        name,
        address1: `${1 + Math.floor(r() * 180)} ${pick(STREETS)}`,
        address2: r() < 0.2 ? `Flat ${1 + Math.floor(r() * 30)}` : '',
        city,
        province,
        zip: `${pick(['N1', 'M4', 'BS1', 'EH3', 'LS2', 'BN1', 'CF10', 'G2'])} ${1 + Math.floor(r() * 9)}${pick(['AB', 'QT', 'HX', 'LP', 'RW'])}`,
        country,
        phone: ''
      }
    }
  })

  /* orders ---------------------------------------------------------------- */
  const orders: Order[] = []
  const seenCustomer = new Set<number>()
  let number = 1001
  for (let ago = 89; ago >= 0; ago--) {
    const day = daysAgo(ago, now)
    const weekend = day.getDay() === 0 || day.getDay() === 6
    const base = 4 + (89 - ago) / 22
    const count = Math.max(1, Math.round(base * (weekend ? 1.25 : 1) * (0.7 + r() * 0.6)))
    for (let i = 0; i < count; i++) {
      const created = new Date(day)
      const maxHour = ago === 0 ? Math.max(1, now.getHours()) : 23
      created.setHours(Math.floor(r() * maxHour), Math.floor(r() * 60), Math.floor(r() * 60), 0)
      if (created > now) created.setTime(now.getTime() - Math.floor(r() * 3600_000))
      const ageH = (now.getTime() - created.getTime()) / 3600_000

      const ci = Math.floor(r() * customers.length)
      const c = customers[ci]!
      const firstOrder = !seenCustomer.has(ci)
      seenCustomer.add(ci)

      const lines = Array.from({ length: 1 + Math.floor(r() * r() * 3) }, () => {
        const p = pick(products)
        return { title: p.title, variant: null, quantity: r() < 0.82 ? 1 : 2, price: p.price }
      })
      const subtotal = round2(lines.reduce((s, l) => s + l.price * l.quantity, 0))
      const shipping = subtotal >= 60 ? 0 : 4.99
      const total = round2(subtotal + shipping)
      const cod = r() < 0.56

      let confirmation: Order['confirmation']
      if (ageH < 0.1) confirmation = 'pending'
      else if (ageH < 8) confirmation = cod ? (r() < 0.55 ? 'awaiting_reply' : 'confirmed') : 'confirmed'
      else {
        const x = r()
        confirmation = !cod ? (x < 0.97 ? 'confirmed' : 'cancelled') : x < 0.79 ? 'confirmed' : x < 0.89 ? 'cancelled' : 'no_response'
      }

      let fulfillment: Order['fulfillment'] = 'unfulfilled'
      if (confirmation === 'confirmed') {
        if (ageH > 96) fulfillment = r() < 0.04 ? 'returned' : 'delivered'
        else if (ageH > 40) fulfillment = 'in_transit'
        else if (ageH > 20) fulfillment = 'fulfilled'
      }

      const riskX = r()
      const risk: Order['risk'] = riskX < 0.86 ? 'low' : riskX < 0.97 ? 'medium' : 'high'
      const flags: OrderFlag[] = []
      if (firstOrder) flags.push('first_order')
      if (risk === 'high') flags.push('suspicious')
      if (r() < 0.03) flags.push('address_changed')

      const timeline: Order['timeline'] = [{ at: iso(created), kind: 'created', text: `Order placed on Shopify · ${cod ? 'Cash on delivery' : 'Paid online'}` }]
      const t = (mins: number) => iso(new Date(created.getTime() + mins * 60_000))
      if (confirmation !== 'pending') {
        timeline.push({ at: t(5), kind: 'message', text: 'Confirmation request sent on WhatsApp' })
        if (confirmation === 'confirmed') timeline.push({ at: t(14 + Math.floor(r() * 90)), kind: 'reply', text: 'Customer confirmed the order' })
        if (confirmation === 'cancelled') timeline.push({ at: t(30 + Math.floor(r() * 200)), kind: 'reply', text: 'Customer cancelled the order' })
        if (confirmation === 'no_response') {
          timeline.push({ at: t(365), kind: 'message', text: 'Reminder sent on WhatsApp' })
          timeline.push({ at: t(725), kind: 'message', text: 'Second reminder sent on WhatsApp' })
          timeline.push({ at: t(1100), kind: 'status', text: 'Marked as no response' })
        }
      }
      if (flags.includes('address_changed')) timeline.push({ at: t(40), kind: 'note', text: 'Customer corrected the delivery address' })
      const carrier = pick(['Royal Mail', 'DPD', 'Evri', 'DHL Express'])
      const trackingNo = `${carrier.slice(0, 2).toUpperCase()}${Math.floor(100000000 + r() * 899999999)}GB`
      if (fulfillment !== 'unfulfilled') timeline.push({ at: t(20 * 60), kind: 'fulfillment', text: `Shipped with ${carrier}` })
      if (fulfillment === 'delivered' || fulfillment === 'returned') timeline.push({ at: t(70 * 60), kind: 'fulfillment', text: 'Delivered' })
      if (fulfillment === 'returned') timeline.push({ at: t(150 * 60), kind: 'status', text: 'Returned by customer' })

      orders.push({
        id: `ord_${number}`,
        number: `#${number}`,
        createdAt: iso(created),
        customer: { name: c.name, phone: c.phone, email: c.email },
        total,
        itemsCount: lines.reduce((s, l) => s + l.quantity, 0),
        paymentMethod: cod ? 'cod' : 'prepaid',
        confirmation,
        fulfillment,
        risk,
        flags,
        items: lines,
        subtotal,
        shipping,
        shippingAddress: { ...c.address, phone: c.phone },
        tracking: fulfillment === 'unfulfilled' ? null : { company: carrier, number: trackingNo, url: null, status: fulfillment === 'in_transit' ? 'In transit' : fulfillment === 'fulfilled' ? 'Label created' : fulfillment === 'returned' ? 'Returned' : 'Delivered' },
        timeline: timeline.sort((a, b) => a.at.localeCompare(b.at)),
        conversationId: null
      })
      number++
    }
  }
  // Two deliberate duplicates in the last day, to show duplicate detection.
  for (const src of orders.slice(-14, -12)) {
    const createdAt = new Date(new Date(src.createdAt).getTime() + 4 * 60_000).toISOString()
    if (new Date(createdAt) > now) continue
    orders.push({ ...src, id: `ord_${number}`, number: `#${number}`, createdAt, confirmation: 'pending', fulfillment: 'unfulfilled', tracking: null, flags: ['duplicate'], risk: 'medium', timeline: [{ at: createdAt, kind: 'created', text: `Order placed on Shopify · possible duplicate of ${src.number}` }] })
    number++
  }
  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  /* campaigns & insights -------------------------------------------------- */
  const campaigns: MockCampaign[] = [
    { id: 'cmp_1', name: 'Linen throw — autumn', objective: 'sales', status: 'active', dailyBudget: 45, startedAt: iso(daysAgo(80, now)), endsAt: null },
    { id: 'cmp_2', name: 'Mug set — past visitors', objective: 'sales', status: 'active', dailyBudget: 20, startedAt: iso(daysAgo(60, now)), endsAt: null },
    { id: 'cmp_3', name: 'Candles — gift season', objective: 'sales', status: 'paused', dailyBudget: 25, startedAt: iso(daysAgo(50, now)), endsAt: null },
    { id: 'cmp_4', name: 'Ceramic lamp — launch', objective: 'sales', status: 'active', dailyBudget: 40, startedAt: iso(daysAgo(21, now)), endsAt: null },
    { id: 'cmp_5', name: 'Brand awareness — UK', objective: 'awareness', status: 'ended', dailyBudget: 30, startedAt: iso(daysAgo(88, now)), endsAt: iso(daysAgo(58, now)) },
    { id: 'cmp_6', name: 'Planters — broad audience', objective: 'sales', status: 'active', dailyBudget: 25, startedAt: iso(daysAgo(12, now)), endsAt: null }
  ]
  const perf: Record<string, { conv: number; aov: number; ctr: number }> = {
    cmp_1: { conv: 0.034, aov: 71, ctr: 0.016 },
    cmp_2: { conv: 0.052, aov: 44, ctr: 0.024 },
    cmp_3: { conv: 0.028, aov: 39, ctr: 0.013 },
    cmp_4: { conv: 0.027, aov: 92, ctr: 0.014 },
    cmp_5: { conv: 0.004, aov: 52, ctr: 0.009 },
    cmp_6: { conv: 0.004, aov: 31, ctr: 0.008 }
  }
  const insights: MockInsight[] = []
  for (const c of campaigns) {
    const start = new Date(c.startedAt!)
    const end = c.endsAt ? new Date(c.endsAt) : c.status === 'paused' ? daysAgo(9, now) : now
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const p = perf[c.id]!
      const spend = round2(c.dailyBudget * (0.82 + r() * 0.18))
      const impressions = Math.round((spend / (9 + r() * 5)) * 1000)
      const clicks = Math.round(impressions * p.ctr * (0.8 + r() * 0.4))
      const purchases = Math.round(clicks * p.conv * (0.6 + r() * 0.8))
      insights.push({ campaignId: c.id, date: dayKey(d), spend, impressions, clicks, purchases, revenue: round2(purchases * p.aov * (0.9 + r() * 0.2)) })
    }
  }
  const spentWithoutSale = round2(insights.filter((i) => i.campaignId === 'cmp_6').reduce((s, i) => s + i.spend, 0))

  const recommendations: Recommendation[] = [
    { id: 'rec_1', kind: 'pause', campaignId: 'cmp_6', campaignName: 'Planters — broad audience', title: 'Pause “Planters — broad audience”', reason: `It has spent ${spentWithoutSale.toFixed(0)} with almost no sales in 12 days.`, change: null, status: 'pending', blockedReason: null, createdAt: iso(daysAgo(0, now)) },
    { id: 'rec_2', kind: 'increase_budget', campaignId: 'cmp_2', campaignName: 'Mug set — past visitors', title: 'Raise the budget of “Mug set — past visitors”', reason: 'It returns more than 5× its spend and runs out of budget by early afternoon.', change: { from: 20, to: 25 }, status: 'pending', blockedReason: null, createdAt: iso(daysAgo(0, now)) },
    { id: 'rec_3', kind: 'new_creative', campaignId: 'cmp_1', campaignName: 'Linen throw — autumn', title: 'Refresh the image for “Linen throw — autumn”', reason: 'Clicks per view have dropped 22% in two weeks — people have seen this ad many times.', change: null, status: 'pending', blockedReason: null, createdAt: iso(daysAgo(1, now)) },
    { id: 'rec_4', kind: 'increase_budget', campaignId: 'cmp_4', campaignName: 'Ceramic lamp — launch', title: 'Raise the budget of “Ceramic lamp — launch”', reason: 'Strong early results.', change: { from: 40, to: 60 }, status: 'blocked', blockedReason: 'A 50% increase is above your limit of 30% per day.', createdAt: iso(daysAgo(1, now)) }
  ]

  /* conversations --------------------------------------------------------- */
  const conversations: Conversation[] = []
  const messages: Record<string, Message[]> = {}
  type Script = { channel: Conversation['channel']; name: string; handle: string; mode: Conversation['mode']; needsHuman: boolean; unread: number; status: Conversation['status']; minsAgo: number; order?: number; lines: [Message['author'], string][] }
  const recent = orders.filter((o) => o.paymentMethod === 'cod').slice(0, 6)
  const scripts: Script[] = [
    { channel: 'whatsapp', name: recent[0]!.customer.name, handle: recent[0]!.customer.phone!, mode: 'auto', needsHuman: false, unread: 1, status: 'open', minsAgo: 3, order: 0, lines: [['automation', `Hi ${recent[0]!.customer.name.split(' ')[0]}, thanks for your order ${recent[0]!.number} from Lumen Home (${recent[0]!.total.toFixed(2)}, cash on delivery). Reply 1 to confirm, 2 to change the address, or 3 to cancel.`], ['customer', '1'], ['automation', 'Thank you, your order is confirmed. We’ll message you when it ships.'], ['customer', 'Great! Roughly when will it arrive?']] },
    { channel: 'whatsapp', name: 'Hana Tanaka', handle: ukPhone(412), mode: 'auto', needsHuman: false, unread: 0, status: 'open', minsAgo: 26, lines: [['customer', 'Hi, is the ceramic table lamp back in stock?'], ['ai', 'Hi Hana! The ceramic table lamp is in stock, but only 3 are left. It’s 89.00 with free delivery, usually 2–3 working days in the UK. Would you like the link?'], ['customer', 'Yes please']] },
    { channel: 'whatsapp', name: 'Omar Haddad', handle: ukPhone(233), mode: 'human', needsHuman: true, unread: 2, status: 'open', minsAgo: 48, lines: [['customer', 'My mug set arrived with one mug broken'], ['ai', 'I’m sorry to hear that, Omar. I’ve passed this to the team so they can sort out a replacement for you.'], ['customer', 'Can I get a refund for the broken one instead?'], ['customer', 'I can send a photo']] },
    { channel: 'messenger', name: 'Freya Walsh', handle: 'Freya Walsh', mode: 'auto', needsHuman: false, unread: 1, status: 'open', minsAgo: 75, lines: [['customer', 'Do you ship to Ireland?'], ['ai', 'Hi Freya! At the moment we deliver within the UK only. We’re planning to add Ireland soon.'], ['customer', 'Ok thanks, please let me know']] },
    { channel: 'whatsapp', name: recent[1]!.customer.name, handle: recent[1]!.customer.phone!, mode: 'auto', needsHuman: false, unread: 0, status: 'open', minsAgo: 130, order: 1, lines: [['automation', `Hi ${recent[1]!.customer.name.split(' ')[0]}, thanks for your order ${recent[1]!.number}. Reply 1 to confirm, 2 to change the address, or 3 to cancel.`], ['customer', '2'], ['automation', 'No problem, please send the full new delivery address.'], ['customer', '14 Mill Road, Flat 3, Bristol BS1 4QT'], ['automation', 'Thanks, the address is updated and your order is confirmed.']] },
    { channel: 'messenger', name: 'Lucas Silva', handle: 'Lucas Silva', mode: 'suggest', needsHuman: false, unread: 1, status: 'open', minsAgo: 190, lines: [['customer', 'Hello, what is the return policy?']] },
    { channel: 'whatsapp', name: 'Aisha Khan', handle: ukPhone(87), mode: 'auto', needsHuman: true, unread: 1, status: 'open', minsAgo: 260, lines: [['customer', 'Can you do a discount if I order 20 candles for a wedding?'], ['ai', 'That sounds lovely! Bulk prices are set by the team, so I’ve asked them to reply to you here shortly.']] },
    { channel: 'whatsapp', name: 'Elias Lindqvist', handle: ukPhone(655), mode: 'auto', needsHuman: false, unread: 0, status: 'closed', minsAgo: 1500, lines: [['customer', 'Where is my order?'], ['ai', 'Your order #1188 was shipped with DPD yesterday and is in transit. Delivery is expected tomorrow.'], ['customer', 'Perfect, thank you']] },
    { channel: 'messenger', name: 'Nora Berg', handle: 'Nora Berg', mode: 'auto', needsHuman: false, unread: 0, status: 'closed', minsAgo: 2900, lines: [['customer', 'Are your candles vegan?'], ['ai', 'Yes, our scented soy candles are made with soy wax and contain no animal products.']] },
    { channel: 'whatsapp', name: 'Theo Moreau', handle: ukPhone(901), mode: 'auto', needsHuman: false, unread: 0, status: 'closed', minsAgo: 4300, lines: [['automation', 'Good news — your order has been delivered. We hope you love it!'], ['customer', 'Thank you!!']] }
  ]
  scripts.forEach((s, i) => {
    const id = `conv_${i + 1}`
    const end = new Date(now.getTime() - s.minsAgo * 60_000)
    const msgs: Message[] = s.lines.map(([author, text], j) => ({
      id: `${id}_m${j + 1}`,
      direction: author === 'customer' ? 'in' : 'out',
      author,
      text,
      at: new Date(end.getTime() - (s.lines.length - 1 - j) * 3 * 60_000).toISOString(),
      status: 'read',
      error: null,
      sources: author === 'ai' ? ['Your products and policies'] : []
    }))
    messages[id] = msgs
    const last = msgs[msgs.length - 1]!
    const lastIn = [...msgs].reverse().find((m) => m.direction === 'in')
    if (s.order !== undefined) recent[s.order]!.conversationId = id
    conversations.push({
      id,
      channel: s.channel,
      provider: s.channel === 'whatsapp' ? 'wa_baileys' : null,
      contact: { name: s.name, handle: s.handle },
      lastMessage: { text: last.text, at: last.at, direction: last.direction, author: last.author },
      unread: s.unread,
      status: s.status,
      mode: s.mode,
      needsHuman: s.needsHuman,
      // A linked WhatsApp phone (Baileys) has no reply window; Messenger/Instagram/Cloud API do.
      windowEndsAt: s.channel !== 'whatsapp' && lastIn ? new Date(new Date(lastIn.at).getTime() + 24 * 3600_000).toISOString() : null,
      orderId: s.order !== undefined ? recent[s.order]!.id : null,
      handoverReason: s.needsHuman ? (s.mode === 'human' ? 'The customer asked for a refund.' : 'The AI wasn’t sure about the answer.') : null,
      draft: s.mode === 'suggest' ? { text: 'Hi! You can return unused items within 30 days of delivery. Return postage is paid by you, unless the item arrived damaged.', sources: ['Policy: Returns'], at: last.at } : null,
      customer: s.order !== undefined ? { name: s.name, orders: orders.filter((o) => o.customer.phone === s.handle).length } : null,
      replyBlocked: null
    })
  })

  /* knowledge ------------------------------------------------------------- */
  const k = (id: number, kind: KnowledgeItem['kind'], title: string, content: string): KnowledgeItem => ({ id: `kn_${id}`, kind, title, content, source: 'manual', fileName: null, enabled: true, updatedAt: iso(daysAgo(10 + id, now)) })
  const knowledge: KnowledgeItem[] = [
    k(1, 'business', 'About Lumen Home', 'Lumen Home is a small UK shop selling natural, handmade homeware: linen, ceramics, wood and candles. We pack every order by hand in Bristol.'),
    k(2, 'shipping', 'Delivery times and prices', 'UK delivery only. Standard delivery 2–3 working days, 4.99. Free delivery on orders of 60 or more. Orders placed before 1pm ship the same day.'),
    k(3, 'policy', 'Returns', 'Unused items can be returned within 30 days of delivery. The customer pays return postage unless the item arrived damaged.'),
    k(4, 'policy', 'Damaged items', 'If something arrives damaged, ask for a photo and offer a free replacement or a refund for that item. Always hand these to the owner.'),
    k(5, 'policy', 'Refunds', 'Refunds go back to the original payment method within 5 working days of us receiving the return. Cash-on-delivery orders are refunded by bank transfer.'),
    k(6, 'faq', 'Do you offer cash on delivery?', 'Yes, cash on delivery is available for all UK orders. We ask you to confirm the order on WhatsApp first.'),
    k(7, 'faq', 'Are the candles vegan?', 'Yes. Our scented candles use soy wax with cotton wicks and contain no animal products.'),
    k(8, 'faq', 'Bulk and wedding orders', 'We are happy to quote for 10 or more items. The owner sets bulk prices, so hand these conversations to the owner.')
  ]

  /* automations & runs ---------------------------------------------------- */
  const automations: AutomationState[] = AUTOMATIONS.map((a, i) => ({
    key: a.key,
    enabled: a.defaultEnabled,
    config: {},
    lastRunAt: a.defaultEnabled ? iso(new Date(now.getTime() - (i + 1) * 7 * 60_000)) : null,
    lastStatus: a.defaultEnabled ? (a.key === 'orders.confirmation' ? 'failed' : 'ok') : null,
    paused: false,
    scheduled: 0
  }))
  const runs: AutomationRun[] = []
  const addRun = (r: Pick<AutomationRun, 'id' | 'key' | 'at' | 'status' | 'summary' | 'detail'>) =>
    runs.push({ ...r, title: AUTOMATIONS.find((a) => a.key === r.key)?.title ?? r.key, canRetry: r.status === 'failed', canStop: false, nextAt: null })
  let runId = 1
  for (const o of orders.slice(0, 60)) {
    const at = new Date(new Date(o.createdAt).getTime() + 5 * 60_000)
    if (at > now) continue
    addRun({ id: `run_${runId++}`, key: 'orders.sync', at: o.createdAt, status: 'succeeded', summary: `Imported order ${o.number} from Shopify`, detail: null })
    if (o.confirmation !== 'pending') {
      const failed = runId % 23 === 0
      addRun({
        id: `run_${runId++}`,
        key: 'orders.confirmation',
        at: at.toISOString(),
        status: failed ? 'failed' : 'succeeded',
        summary: failed ? `Couldn’t send the confirmation for ${o.number}` : `Asked ${o.customer.name} to confirm ${o.number} on WhatsApp`,
        detail: failed ? 'This phone number isn’t on WhatsApp. The order is waiting for you in Orders.' : null
      })
    }
    if (o.flags.includes('duplicate')) addRun({ id: `run_${runId++}`, key: 'orders.risk_check', at: o.createdAt, status: 'succeeded', summary: `Flagged ${o.number} as a possible duplicate`, detail: null })
  }
  addRun({ id: `run_${runId++}`, key: 'ads.recommendations', at: iso(new Date(now.getTime() - 50 * 60_000)), status: 'waiting_approval', summary: 'Suggested pausing “Planters — broad audience”', detail: 'Waiting for your approval in Ads.' })
  addRun({ id: `run_${runId++}`, key: 'business.daily_report', at: iso(new Date(daysAgo(0, now).setHours(8, 0, 0, 0))), status: 'succeeded', summary: 'Sent yesterday’s summary to your WhatsApp', detail: null })
  addRun({ id: `run_${runId++}`, key: 'business.inventory_alerts', at: iso(new Date(now.getTime() - 3 * 3600_000)), status: 'succeeded', summary: 'Low stock: Terracotta planter (2 left)', detail: null })
  runs.sort((a, b) => b.at.localeCompare(a.at))

  /* integrations ---------------------------------------------------------- */
  const connected: Partial<Record<IntegrationKind, { account: string | null; hints: Record<string, string>; settings?: Record<string, string> }>> = {
    shopify: { account: 'lumen-home.myshopify.com', hints: { clientSecret: 'a71d' }, settings: { storeDomain: 'lumen-home.myshopify.com', clientId: '5c1e0f7d2b9a4c3e8f6a1b2c3d4e5f60' } },
    meta_ads: { account: 'Lumen Home · act_4410093', hints: { accessToken: 'Zk3Q' }, settings: { adAccountId: 'act_4410093', pageId: '1093381' } },
    wa_baileys: { account: ukPhone(123), hints: {} },
    messenger: { account: 'Lumen Home (Page)', hints: { pageAccessToken: 'Qe8L', appSecret: '22bd' }, settings: { pageId: '1093381' } },
    openai: { account: null, hints: { apiKey: 'T0aB' }, settings: { model: DEFAULT_MODEL.openai, analysisModel: DEFAULT_MODEL.openai } }
  }
  const webhookKinds: IntegrationKind[] = ['shopify', 'wa_cloud', 'messenger', 'instagram']
  const integrations: Integration[] = INTEGRATIONS.map((def) => {
    const c = connected[def.kind]
    return {
      kind: def.kind,
      status: c ? 'connected' : 'disconnected',
      enabled: !!c,
      account: c?.account ?? null,
      lastSyncAt: c ? iso(new Date(now.getTime() - 2 * 60_000)) : null,
      lastError: null,
      credentials: Object.fromEntries(def.fields.filter((f) => f.type === 'secret').map((f) => [f.key, { configured: !!c?.hints[f.key], hint: c?.hints[f.key] ? hint(c.hints[f.key]!) : null, updatedAt: c?.hints[f.key] ? iso(daysAgo(20, now)) : null }])),
      settings: c?.settings ?? {},
      webhookUrl: c && webhookKinds.includes(def.kind) ? `https://nexora.example.com/api/v1/webhooks/${def.kind.replace('_', '-')}` : null,
      webhookVerifyToken: c && def.kind !== 'shopify' && webhookKinds.includes(def.kind) ? 'sample-verify-token' : null,
      checkedAt: c ? iso(new Date(now.getTime() - 2 * 60_000)) : null,
      permissions: (def.permissions ?? []).map((p) => ({ label: p.label, granted: c ? true : null })),
      notes: []
    }
  })

  const aiLog: AiRequestLog[] = Array.from({ length: 90 }, (_, i) => {
    const purpose = i % 11 === 0 ? ('assistant' as const) : i % 17 === 0 ? ('ad_copy' as const) : ('support_reply' as const)
    const input = 900 + Math.floor(r() * 1800)
    const output = 80 + Math.floor(r() * 260)
    const ok = i !== 7
    const at = new Date(now.getTime() - (i * 7.3 + r() * 3) * 3600_000)
    return { id: `log_${i + 1}`, at: iso(at), provider: 'openai' as const, model: DEFAULT_MODEL.openai, purpose, inputTokens: ok ? input : 0, outputTokens: ok ? output : 0, costUsd: ok ? estimateCost(DEFAULT_MODEL.openai, { input, output, cached: 0 }, dayKey(at)) : null, latencyMs: 700 + Math.floor(r() * 1900), ok, error: ok ? null : 'OpenAI is busy right now.', fallback: false }
  })

  const notifications: AppNotification[] = [
    { id: 'n1', at: iso(new Date(now.getTime() - 48 * 60_000)), event: 'new_inquiry', title: 'Omar Haddad needs you', body: 'Asked for a refund for a broken mug.', read: false, href: '/inbox/?id=conv_3' },
    { id: 'n2', at: iso(new Date(now.getTime() - 3 * 3600_000)), event: 'low_inventory', title: 'Terracotta planter is almost sold out', body: '2 left in stock.', read: false, href: '/analytics/' },
    { id: 'n3', at: iso(new Date(now.getTime() - 4 * 3600_000)), event: 'poor_campaign', title: '“Planters — broad audience” isn’t selling', body: 'NEXORA suggests pausing it.', read: false, href: '/ads/' },
    { id: 'n4', at: iso(new Date(now.getTime() - 5 * 3600_000)), event: 'suspicious_order', title: 'Possible duplicate order', body: 'Two orders from the same customer within minutes.', read: true, href: '/orders/?status=flagged' },
    { id: 'n5', at: iso(new Date(daysAgo(0, now).setHours(8, 0, 0, 0))), event: 'daily_summary', title: 'Yesterday at Lumen Home', body: 'Summary sent to your WhatsApp.', read: true, href: '/' }
  ].filter((n) => n.at <= now.toISOString()) as AppNotification[]

  return {
    version: 5,
    createdAt: iso(now),
    owner: null,
    authenticated: false,
    business: { name: 'Lumen Home', currency: 'GBP', timezone: 'Europe/London', country: 'GB', supportEmail: 'hello@example.com', supportPhone: ukPhone(123), website: 'lumenhome.example' },
    preferences: { theme: 'system', accent: 'indigo', sidebar: 'expanded', density: 'comfortable', dashboardRange: '30d' },
    products,
    orders,
    campaigns,
    insights,
    recommendations,
    guard: { mode: 'approval', dailyCap: 200, monthlyCap: 5000, maxBudgetIncreasePct: 30 },
    media: [],
    conversations,
    messages,
    knowledge,
    support: {
      enabled: true,
      tone: 'friendly',
      creativity: 'balanced',
      replyLength: 'short',
      languages: ['en'],
      matchCustomerLanguage: true,
      instructions: 'Keep replies short and warm. Sign off as “Lumen Home”. Never promise delivery dates we can’t keep.',
      introduce: true,
      defaultMode: 'auto',
      hours: 'always',
      channels: { wa_baileys: { mode: 'default', instructions: '' }, wa_cloud: { mode: 'default', instructions: '' }, messenger: { mode: 'suggest', instructions: '' }, instagram: { mode: 'default', instructions: '' } },
      escalation: { keywords: ['refund', 'complaint', 'broken', 'lawyer'], onComplaint: true, onRefundRequest: true, whenUnsure: true, message: 'Thanks for your message! A member of our team will reply here as soon as possible.' },
      limits: { perConversation: 20, perDay: 300, requestsPerDay: 1000, monthlyBudgetUsd: 20 },
      provider: { primary: 'openai', fallback: false }
    },
    automations,
    runs,
    workflows: [],
    automationSettings: { businessHours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' } },
    integrations,
    baileys: [{ id: 'wa_1', label: 'Store number', phone: ukPhone(123), status: 'connected', lastActivityAt: iso(new Date(now.getTime() - 3 * 60_000)), sentToday: 37, dailyLimit: 250 }],
    pairing: {},
    routing: { defaultProvider: 'wa_baileys', fallbackEnabled: false },
    notificationSettings: {
      whatsappEnabled: true,
      provider: 'default',
      recipientPhone: ukPhone(456),
      events: Object.fromEntries(OWNER_EVENTS.map((e) => [e.key, e.defaultOn])) as OwnerNotificationSettings['events'],
      quietHours: { enabled: true, from: '22:00', to: '07:30' },
      dailySummaryAt: '08:00'
    },
    notifications,
    sessions: [
      { id: 'sess_1', device: 'This browser', location: 'Bristol, UK', lastActiveAt: iso(now), current: true },
      { id: 'sess_2', device: 'NEXORA desktop · Windows', location: 'Bristol, UK', lastActiveAt: iso(daysAgo(1, now)), current: false }
    ],
    costs: { shipping: { perOrder: 3.4, percent: 0 }, codFee: { perOrder: 0, percent: 2 }, paymentFee: null, other: null },
    expenses: [
      { id: 'exp_1', label: 'Studio rent', category: 'rent', amount: 450, repeats: 'monthly', startsOn: dayKey(daysAgo(200, now)), endsOn: null },
      { id: 'exp_2', label: 'Boxes and paper', category: 'packaging', amount: 86.5, repeats: 'once', startsOn: dayKey(daysAgo(9, now)), endsOn: null }
    ],
    insightsCard: null,
    reports: [],
    threads: [],
    aiLog
  }
}
