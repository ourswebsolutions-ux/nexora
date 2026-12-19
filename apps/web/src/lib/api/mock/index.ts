/**
 * Development-only transport answering every contract endpoint from in-browser sample data.
 * It enforces the same rules the server will (auth, requirements, spending limits) so screens
 * behave realistically. It is loaded only when NEXT_PUBLIC_DATA_SOURCE=mock and is never part of
 * a production build.
 */
import type { z } from 'zod'
import {
  ACTIONS,
  AiProvider,
  AI_MODELS,
  AUTOMATIONS,
  DEFAULT_MODEL,
  PRICES_CHECKED_ON,
  contract,
  integrationDef,
  KNOWLEDGE_MAX,
  modelPrice,
  missingRequirements,
  validateWorkflow,
  workflowNeeds,
  type ActivityItem,
  type AiProviders,
  type Campaign,
  type Contract,
  type Conversation,
  type EndpointId,
  type InputOf,
  type IntegrationKind,
  type OutputOf,
  type PairingState,
  type Workflow,
  type WorkflowInput
} from '@nexora/shared'
import { ApiError, type Transport } from '../types'
import { SAMPLE_MODEL, adsInsights, analytics, answer, campaignRow, dayOf, eachDay, inRange, insights, period, previousRange, report, usage } from './business'
import { csv, sampleQr, simplePdf } from './files'
import { createSeed, dayKey, round2, type MockDb } from './seed'

const STORAGE_KEY = 'nexora.sample-data'

/* ------------------------------------------------------------ storage ---- */

let db: MockDb | null = null

function load(): MockDb {
  if (db) return db
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as MockDb
        if (parsed.version === 5) return (db = parsed)
      }
    } catch {
      /* corrupted sample data: start over */
    }
  }
  return (db = createSeed())
}

function save(): void {
  if (db && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db))
    } catch {
      /* storage full: keep working in memory */
    }
  }
}

export function resetMockDb(): void {
  const keepOwner = db?.owner ?? null
  db = createSeed()
  db.owner = keepOwner
  db.authenticated = !!keepOwner
  save()
}

async function hash(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`nexora-sample:${text}`))
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

/* ------------------------------------------------------------ helpers ---- */

const nowIso = () => new Date().toISOString()
const conflict = (message: string) => new ApiError(message, 409)
const invalid = (message: string, fieldErrors: Record<string, string> = {}) => new ApiError(message, 400, fieldErrors)
const notFound = (what: string) => new ApiError(`This ${what} no longer exists.`, 404)

function isConnected(d: MockDb, kind: IntegrationKind): boolean {
  const i = d.integrations.find((x) => x.kind === kind)
  return !!i && i.status === 'connected' && i.enabled
}
const connectedSet = (d: MockDb) => new Set(d.integrations.filter((i) => i.status === 'connected' && i.enabled).map((i) => i.kind))
const whatsappConnected = (d: MockDb) => isConnected(d, 'wa_baileys') || isConnected(d, 'wa_cloud')
const aiConnected = (d: MockDb) => AiProvider.options.some((k) => isConnected(d, k))
const isAiProvider = (k: IntegrationKind): k is AiProvider => (AiProvider.options as readonly string[]).includes(k)
const automationOn = (d: MockDb, key: string) => !!d.automations.find((a) => a.key === key)?.enabled
const kindName = (k: IntegrationKind) => integrationDef(k).name

function checkWorkflow(w: WorkflowInput): void {
  const errors = validateWorkflow(w)
  if (Object.keys(errors).length) throw invalid(Object.values(errors)[0]!, errors)
}
function findWorkflow(d: MockDb, id: string): Workflow {
  const w = d.workflows.find((x) => x.id === id)
  if (!w) throw notFound('workflow')
  return w
}

function syncBaileysIntegration(d: MockDb) {
  const i = d.integrations.find((x) => x.kind === 'wa_baileys')!
  const live = d.baileys.find((a) => a.status === 'connected')
  i.status = live ? 'connected' : 'disconnected'
  i.enabled = !!live && (i.enabled || i.status === 'connected')
  i.account = live?.phone ?? null
  i.lastSyncAt = live ? nowIso() : i.lastSyncAt
  if (d.routing.defaultProvider === 'wa_baileys' && !live) d.routing.defaultProvider = isConnected(d, 'wa_cloud') ? 'wa_cloud' : null
  if (!d.routing.defaultProvider && live) d.routing.defaultProvider = 'wa_baileys'
}

function findConversation(d: MockDb, id: string): Conversation {
  const c = d.conversations.find((x) => x.id === id)
  if (!c) throw notFound('conversation')
  return c
}
function findReport(d: MockDb, id: string) {
  const r = d.reports.find((x) => x.id === id)
  if (!r) throw notFound('report')
  return r
}

function providers(d: MockDb): AiProviders {
  const today = dayKey(new Date())
  return {
    pricesCheckedOn: PRICES_CHECKED_ON,
    providers: AiProvider.options.map((kind) => {
      const i = d.integrations.find((x) => x.kind === kind)!
      const model = i.settings.model || DEFAULT_MODEL[kind]
      return {
        kind,
        name: kindName(kind),
        status: i.status,
        enabled: i.enabled,
        lastError: i.lastError,
        model,
        analysisModel: i.settings.analysisModel || model,
        models: AI_MODELS.filter((m) => m.provider === kind).map((m) => {
          const price = modelPrice(m.id, today)
          return { id: m.id, label: m.label, note: m.note, tier: m.tier, inputUsd: price?.input ?? null, outputUsd: price?.output ?? null }
        })
      }
    })
  }
}

function suggestFor(d: MockDb, text: string): { reply: string; sources: string[]; escalate: boolean } {
  const t = text.toLowerCase()
  const kn = (id: string) => d.knowledge.find((k) => k.id === id && k.enabled)
  const product = d.products.find((p) => t.includes(p.title.toLowerCase().split(' ').slice(-1)[0]!) || t.includes(p.title.toLowerCase()))
  const escalate = d.support.escalation.keywords.some((k) => t.includes(k.toLowerCase())) || (d.support.escalation.onRefundRequest && t.includes('refund'))
  if (escalate) {
    const policy = kn('kn_4') ?? kn('kn_5')
    return { reply: 'I’m sorry about this. I’ve passed your message to the team and they’ll reply here shortly.', sources: policy ? [`Policy: ${policy.title}`, 'Escalation rule: refund or complaint'] : ['Escalation rule'], escalate: true }
  }
  if (product) {
    const stock = product.available > 0 ? `in stock (${product.available} left)` : 'sold out right now'
    return { reply: `The ${product.title.toLowerCase()} is ${product.price.toFixed(2)} and is ${stock}. Delivery in the UK usually takes 2–3 working days.`, sources: [`Product: ${product.title} — price ${product.price.toFixed(2)}, stock ${product.available}`, 'Shipping: Delivery times and prices'], escalate: false }
  }
  if (/(arriv|deliver|ship|when)/.test(t)) {
    const s = kn('kn_2')
    return { reply: 'We deliver within the UK in 2–3 working days. Orders placed before 1pm ship the same day, and you’ll get a tracking link on WhatsApp.', sources: s ? [`Shipping: ${s.title}`] : [], escalate: false }
  }
  if (/(return|exchange|send back)/.test(t)) {
    const s = kn('kn_3')
    return { reply: 'You can return unused items within 30 days of delivery. Just reply here and we’ll send the return address.', sources: s ? [`Policy: ${s.title}`] : [], escalate: false }
  }
  return { reply: 'Thanks for your message! I’m not completely sure about this one, so I’ve asked the team to reply here shortly.', sources: ['No matching store information — handed to you'], escalate: d.support.escalation.whenUnsure }
}

/* ----------------------------------------------------------- handlers ---- */

type Handlers = { [K in EndpointId]: (input: z.output<Contract[K]['input']>, d: MockDb) => OutputOf<K> | Promise<OutputOf<K>> }

const authStatus = (d: MockDb) => ({ setupRequired: !d.owner, authenticated: d.authenticated && !!d.owner, owner: d.owner ? { name: d.owner.name, email: d.owner.email } : null, mode: 'vps' as const })

const handlers: Handlers = {
  /* auth */
  'auth.status': (_, d) => authStatus(d),
  'auth.setup': async (input, d) => {
    if (d.owner) throw conflict('NEXORA is already set up. Sign in instead.')
    d.owner = { name: input.ownerName, email: input.email.toLowerCase(), passwordHash: await hash(input.password) }
    d.business = { ...d.business, name: input.businessName, currency: input.currency, timezone: input.timezone, country: input.country }
    d.authenticated = true
    return authStatus(d)
  },
  'auth.login': async (input, d) => {
    if (!d.owner) throw conflict('NEXORA isn’t set up yet.')
    if (input.email.toLowerCase() !== d.owner.email || (await hash(input.password)) !== d.owner.passwordHash) throw invalid('That email and password don’t match.')
    d.authenticated = true
    return authStatus(d)
  },
  'auth.logout': (_, d) => ((d.authenticated = false), { ok: true }),
  'auth.changePassword': async (input, d) => {
    if (!d.owner || (await hash(input.currentPassword)) !== d.owner.passwordHash) throw invalid('Your current password is not correct.', { currentPassword: 'Not correct' })
    d.owner.passwordHash = await hash(input.newPassword)
    d.sessions = d.sessions.filter((s) => s.current)
    return { ok: true }
  },
  'auth.sessions': (_, d) => d.sessions,
  'auth.revokeOtherSessions': (_, d) => ((d.sessions = d.sessions.filter((s) => s.current)), { ok: true }),
  // Sample data has no e-mail: the answer is the same as a server without SMTP.
  'auth.forgotPassword': () => ({ ok: true as const, delivery: 'command' as const }),
  'auth.resetPassword': () => {
    throw invalid('Reset links only work with a NEXORA server. With sample data, use “Reset sample data” instead.')
  },
  // Sample data runs in the browser: there is no server, worker or backup to report on.
  'system.status': () => ({
    version: 'sample',
    mode: 'vps' as const,
    startedAt: null,
    checkedAt: new Date().toISOString(),
    database: 'ok' as const,
    databaseMs: null,
    worker: { online: false, lastSeenAt: null },
    queues: [],
    web: { state: 'unknown' as const, detail: 'Sample data runs in this browser only; there is no NEXORA server to check.' },
    webhooks: { state: 'none' as const, address: null, detail: 'Sample data has no server, so Shopify and Meta can’t reach it.' },
    integrations: { connected: 0, problems: [] },
    backup: null
  }),

  /* business */
  'business.get': (_, d) => d.business,
  'business.update': (input, d) => (d.business = input),
  'preferences.get': (_, d) => d.preferences,
  'preferences.update': (input, d) => (d.preferences = input),

  /* dashboard */
  'dashboard.summary': ({ range }, d) => {
    const f = period(d, range)
    const p = period(d, previousRange(range))
    const days = eachDay(range)
    const conn = connectedSet(d)
    const inRangeMsgs = (ch: string) =>
      d.conversations.filter((c) => c.channel === ch).reduce((s, c) => s + (d.messages[c.id] ?? []).filter((m) => inRange(dayOf(m.at), range)).length, 0)
    const open = d.conversations.filter((c) => c.status === 'open')
    const wrote = (id: string, author: string) => (d.messages[id] ?? []).some((m) => m.author === author && inRange(dayOf(m.at), range))
    const byAi = d.conversations.filter((c) => wrote(c.id, 'ai'))
    const aiAlone = byAi.filter((c) => !c.needsHuman && !wrote(c.id, 'owner')).length
    const inPeriod = d.orders.filter((o) => inRange(dayOf(o.createdAt), range))
    const threshold = Number(d.automations.find((a) => a.key === 'business.inventory_alerts')?.config.threshold ?? 5)
    return {
      range,
      sources: { shopify: conn.has('shopify'), meta: conn.has('meta_ads'), messaging: whatsappConnected(d) || conn.has('messenger') || conn.has('instagram') },
      orders: {
        total: { value: f.totals.orders, previous: p.totals.orders },
        confirmed: f.totals.confirmed,
        pending: inPeriod.filter((o) => o.confirmation === 'pending' || o.confirmation === 'awaiting_reply').length,
        cancelled: f.totals.cancelled
      },
      revenue: { value: f.totals.sales, previous: p.totals.sales },
      profit: { value: f.totals.netProfit, previous: p.totals.netProfit, completeness: f.completeness },
      adSpend: { value: f.totals.adSpend, previous: p.totals.adSpend },
      roas: { value: f.totals.roas, previous: p.totals.roas },
      activeCampaigns: d.campaigns.filter((c) => c.status === 'active').length,
      messages: { whatsapp: inRangeMsgs('whatsapp'), messenger: inRangeMsgs('messenger'), instagram: inRangeMsgs('instagram') },
      support: { open: open.length, needsHuman: open.filter((c) => c.needsHuman).length, aiResolvedPct: byAi.length ? Math.round((aiAlone / byAi.length) * 100) : null },
      inventoryAlerts: d.products.filter((p) => p.available <= threshold).map((p) => ({ productId: p.id, title: p.title, available: p.available, threshold })),
      automations: { enabled: d.automations.filter((a) => a.enabled).length, total: d.automations.length, failedToday: d.runs.filter((r) => r.status === 'failed' && dayOf(r.at) === dayKey(new Date())).length },
      series: days.map((day) => {
        const t = period(d, { from: day, to: day }).totals
        return { date: day, revenue: t.sales, orders: t.orders, adSpend: t.adSpend }
      })
    }
  },
  'dashboard.activity': ({ limit }, d) => {
    const items: ActivityItem[] = []
    for (const o of d.orders.slice(0, limit)) {
      items.push({ id: `a_${o.id}`, at: o.createdAt, kind: 'order', title: `New order ${o.number} · ${o.customer.name}`, detail: o.paymentMethod === 'cod' ? 'Cash on delivery' : 'Paid', amount: o.total, tone: o.flags.includes('duplicate') || o.flags.includes('suspicious') ? 'warning' : 'neutral', href: `/orders/?id=${o.id}` })
    }
    for (const c of d.conversations.filter((x) => x.status === 'open')) {
      items.push({ id: `a_${c.id}`, at: c.lastMessage.at, kind: 'message', title: c.needsHuman ? `${c.contact.name} is waiting for you` : `Message from ${c.contact.name}`, detail: c.lastMessage.text, amount: null, tone: c.needsHuman ? 'danger' : 'neutral', href: `/inbox/?id=${c.id}` })
    }
    for (const r of d.runs.filter((x) => x.status !== 'succeeded' || !x.key.startsWith('orders.'))) {
      items.push({ id: `a_${r.id}`, at: r.at, kind: r.key.startsWith('ads.') ? 'ad' : 'automation', title: r.summary, detail: r.detail, amount: null, tone: r.status === 'failed' ? 'danger' : r.status === 'waiting_approval' ? 'warning' : 'success', href: r.key.startsWith('ads.') ? '/ads/' : '/automations/?tab=history' })
    }
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
  },

  /* orders */
  'orders.list': (q, d) => {
    const s = q.search.toLowerCase()
    const rows = d.orders.filter((o) => {
      if (q.status === 'flagged') {
        if (!(o.flags.includes('duplicate') || o.flags.includes('suspicious') || o.risk === 'high')) return false
      } else if (q.status !== 'all' && o.confirmation !== q.status) return false
      if (!s) return true
      return o.number.toLowerCase().includes(s) || o.customer.name.toLowerCase().includes(s) || (o.customer.phone ?? '').replace(/\s/g, '').includes(s.replace(/\s/g, '')) || (o.customer.email ?? '').toLowerCase().includes(s)
    })
    const start = (q.page - 1) * q.pageSize
    return {
      items: rows.slice(start, start + q.pageSize).map(({ items: _i, subtotal: _s, shipping: _sh, shippingAddress: _a, tracking: _t, timeline: _tl, conversationId: _c, ...rest }) => rest),
      total: rows.length,
      page: q.page,
      pageSize: q.pageSize
    }
  },
  'orders.counts': (_, d) => {
    const c = { all: d.orders.length, pending: 0, awaiting_reply: 0, confirmed: 0, cancelled: 0, no_response: 0, flagged: 0 }
    for (const o of d.orders) {
      c[o.confirmation]++
      if (o.flags.includes('duplicate') || o.flags.includes('suspicious') || o.risk === 'high') c.flagged++
    }
    return c
  },
  'orders.get': ({ id }, d) => {
    const o = d.orders.find((x) => x.id === id)
    if (!o) throw notFound('order')
    return o
  },
  'orders.confirm': ({ id }, d) => {
    const o = d.orders.find((x) => x.id === id)
    if (!o) throw notFound('order')
    if (o.confirmation === 'cancelled') throw conflict('This order was cancelled. Ask the customer to place a new order.')
    o.confirmation = 'confirmed'
    o.timeline.push({ at: nowIso(), kind: 'status', text: 'Confirmed by you' })
    return o
  },
  'orders.cancel': ({ id, reason }, d) => {
    const o = d.orders.find((x) => x.id === id)
    if (!o) throw notFound('order')
    if (o.fulfillment !== 'unfulfilled') throw conflict('This order has already shipped, so it can’t be cancelled here.')
    o.confirmation = 'cancelled'
    o.timeline.push({ at: nowIso(), kind: 'status', text: reason ? `Cancelled by you: ${reason}` : 'Cancelled by you' })
    return o
  },
  'orders.updateAddress': ({ id, address }, d) => {
    const o = d.orders.find((x) => x.id === id)
    if (!o) throw notFound('order')
    if (o.fulfillment !== 'unfulfilled') throw conflict('This order has already shipped. Contact the carrier to change the address.')
    o.shippingAddress = address
    if (!o.flags.includes('address_changed')) o.flags.push('address_changed')
    o.timeline.push({ at: nowIso(), kind: 'note', text: 'Delivery address updated by you' })
    return o
  },
  'orders.resendConfirmation': ({ id }, d) => {
    const o = d.orders.find((x) => x.id === id)
    if (!o) throw notFound('order')
    if (!whatsappConnected(d)) throw conflict('Connect WhatsApp to send confirmation messages.')
    if (o.confirmation === 'confirmed' || o.confirmation === 'cancelled') throw conflict('This order doesn’t need confirming any more.')
    o.confirmation = 'awaiting_reply'
    o.timeline.push({ at: nowIso(), kind: 'message', text: 'Confirmation request sent again on WhatsApp' })
    return o
  },

  /* inbox */
  'inbox.list': (q, d) => {
    const s = q.search.toLowerCase()
    return d.conversations
      .filter((c) => (q.channel === 'all' || c.channel === q.channel) && (q.view === 'closed' ? c.status === 'closed' : c.status === 'open' && (q.view !== 'needs_human' || c.needsHuman)))
      .filter((c) => !s || c.contact.name.toLowerCase().includes(s) || c.contact.handle.toLowerCase().includes(s) || c.lastMessage.text.toLowerCase().includes(s))
      .sort((a, b) => b.lastMessage.at.localeCompare(a.lastMessage.at))
  },
  'inbox.counts': (_, d) => ({
    open: d.conversations.filter((c) => c.status === 'open').length,
    needs_human: d.conversations.filter((c) => c.status === 'open' && c.needsHuman).length,
    closed: d.conversations.filter((c) => c.status === 'closed').length,
    unread: d.conversations.reduce((s, c) => s + c.unread, 0)
  }),
  'inbox.messages': ({ id }, d) => d.messages[id] ?? [],
  'inbox.send': ({ id, text }, d) => {
    const c = d.conversations.find((x) => x.id === id)
    if (!c) throw notFound('conversation')
    if (c.windowEndsAt && c.windowEndsAt < nowIso()) throw conflict('More than 24 hours have passed since this customer’s last message, so the platform only allows approved templates.')
    if (c.channel === 'whatsapp' && !whatsappConnected(d)) throw conflict('WhatsApp is disconnected. Reconnect it in Integrations to reply.')
    const m = { id: `${id}_m${Date.now()}`, direction: 'out' as const, author: 'owner' as const, text, at: nowIso(), status: 'sent' as const, error: null, sources: [] }
    ;(d.messages[id] ??= []).push(m)
    c.lastMessage = { text, at: m.at, direction: 'out', author: 'owner' }
    c.needsHuman = false
    c.handoverReason = null
    c.draft = null
    c.unread = 0
    if (c.status === 'closed') c.status = 'open'
    return m
  },
  'inbox.discardDraft': ({ id }, d) => {
    const c = findConversation(d, id)
    c.draft = null
    return c
  },
  'inbox.markRead': ({ id }, d) => {
    const c = d.conversations.find((x) => x.id === id)
    if (c) c.unread = 0
    return { ok: true }
  },
  'inbox.setMode': ({ id, mode }, d) => {
    const c = d.conversations.find((x) => x.id === id)
    if (!c) throw notFound('conversation')
    if (mode !== 'human' && !aiConnected(d)) throw conflict('Connect an AI provider in Integrations to let AI reply.')
    c.mode = mode
    if (mode === 'human') c.draft = null
    else (c.needsHuman = false), (c.handoverReason = null)
    return c
  },
  'inbox.setStatus': ({ id, status }, d) => {
    const c = d.conversations.find((x) => x.id === id)
    if (!c) throw notFound('conversation')
    c.status = status
    if (status === 'closed') (c.needsHuman = false), (c.handoverReason = null), (c.draft = null), (c.unread = 0)
    return c
  },
  'inbox.suggest': ({ id }, d) => {
    if (!aiConnected(d)) throw conflict('Connect an AI provider in Integrations to get reply suggestions.')
    const lastIn = [...(d.messages[id] ?? [])].reverse().find((m) => m.direction === 'in')
    const s = suggestFor(d, lastIn?.text ?? '')
    return { text: s.reply, sources: s.sources }
  },

  /* ads */
  'ads.overview': ({ range }, d) => {
    const ins = d.insights.filter((i) => inRange(i.date, range))
    const sum = (k: 'spend' | 'impressions' | 'clicks' | 'purchases' | 'revenue') => ins.reduce((s, i) => s + i[k], 0)
    const spend = round2(sum('spend'))
    const revenue = round2(sum('revenue'))
    const impressions = sum('impressions')
    const clicks = sum('clicks')
    const today = dayKey(new Date())
    const month = today.slice(0, 7)
    return {
      spend,
      revenue,
      roas: spend ? round2(revenue / spend) : null,
      purchases: sum('purchases'),
      impressions,
      clicks,
      ctr: impressions ? round2((clicks / impressions) * 100) : null,
      cpc: clicks ? round2(spend / clicks) : null,
      spendToday: round2(d.insights.filter((i) => i.date === today).reduce((s, i) => s + i.spend, 0)),
      spendThisMonth: round2(d.insights.filter((i) => i.date.startsWith(month)).reduce((s, i) => s + i.spend, 0)),
      series: eachDay(range).map((day) => ({ date: day, spend: round2(ins.filter((i) => i.date === day).reduce((s, i) => s + i.spend, 0)), revenue: round2(ins.filter((i) => i.date === day).reduce((s, i) => s + i.revenue, 0)) })),
      guard: d.guard
    }
  },
  'ads.insights': ({ range }, d) => adsInsights(d, range),
  'ads.campaigns': ({ range }, d) => d.campaigns.map((c) => campaignRow(d, c, range)),
  'ads.setCampaignStatus': ({ id, status }, d) => {
    const c = d.campaigns.find((x) => x.id === id)
    if (!c) throw notFound('campaign')
    if (!isConnected(d, 'meta_ads')) throw conflict('Meta Ads is disconnected. Reconnect it in Integrations first.')
    if (c.status === 'ended' || c.status === 'draft') throw conflict('This campaign can’t be switched on or off.')
    if (status === 'active') {
      const activeBudget = d.campaigns.filter((x) => x.status === 'active' && x.id !== id).reduce((s, x) => s + x.dailyBudget, 0)
      if (activeBudget + c.dailyBudget > d.guard.dailyCap) throw conflict(`Turning this on would raise daily ad spend to ${(activeBudget + c.dailyBudget).toFixed(0)}, above your limit of ${d.guard.dailyCap.toFixed(0)}.`)
    }
    c.status = status
    const today = dayKey(new Date())
    return { campaign: campaignRow(d, c, { from: today, to: today }), message: status === 'paused' ? 'Campaign paused. It stops spending within a few minutes.' : 'Campaign switched on.' }
  },
  'ads.updateCampaign': ({ id, name, dailyBudget }, d) => {
    const c = d.campaigns.find((x) => x.id === id)
    if (!c) throw notFound('campaign')
    if (!isConnected(d, 'meta_ads')) throw conflict('Meta Ads is disconnected. Reconnect it in Integrations first.')
    if (dailyBudget !== undefined && dailyBudget > c.dailyBudget) {
      const pct = ((dailyBudget - c.dailyBudget) / c.dailyBudget) * 100
      if (pct > d.guard.maxBudgetIncreasePct) throw conflict(`A ${pct.toFixed(0)}% increase is above your limit of ${d.guard.maxBudgetIncreasePct}% at a time. Change your spending limits to allow it.`)
    }
    if (name !== undefined) c.name = name
    if (dailyBudget !== undefined) c.dailyBudget = dailyBudget
    const today = dayKey(new Date())
    return { campaign: campaignRow(d, c, { from: today, to: today }), message: 'Saved (sample mode).' }
  },
  'ads.recommendations': (_, d) => d.recommendations,
  'ads.decide': ({ id, decision }, d) => {
    const rec = d.recommendations.find((x) => x.id === id)
    if (!rec) throw notFound('suggestion')
    if (rec.status === 'executed' || rec.status === 'rejected') throw conflict('This suggestion has already been handled.')
    if (decision === 'reject') return Object.assign(rec, { status: 'rejected' as const })
    const c = d.campaigns.find((x) => x.id === rec.campaignId)
    if (rec.kind === 'pause' && c) {
      c.status = 'paused'
      return Object.assign(rec, { status: 'executed' as const })
    }
    if ((rec.kind === 'increase_budget' || rec.kind === 'decrease_budget') && c && rec.change?.from != null && rec.change.to != null) {
      const pct = ((rec.change.to - rec.change.from) / rec.change.from) * 100
      const total = d.campaigns.filter((x) => x.status === 'active' && x.id !== c.id).reduce((s, x) => s + x.dailyBudget, 0) + rec.change.to
      const reason =
        pct > d.guard.maxBudgetIncreasePct
          ? `A ${pct.toFixed(0)}% increase is above your limit of ${d.guard.maxBudgetIncreasePct}% per day.`
          : total > d.guard.dailyCap
            ? `This would raise daily ad spend to ${total.toFixed(0)}, above your limit of ${d.guard.dailyCap.toFixed(0)}.`
            : null
      if (reason) {
        Object.assign(rec, { status: 'blocked' as const, blockedReason: reason })
        throw conflict(`${reason} Change your spending limits to allow it.`)
      }
      c.dailyBudget = rec.change.to
      return Object.assign(rec, { status: 'executed' as const, blockedReason: null })
    }
    return Object.assign(rec, { status: 'approved' as const })
  },
  'ads.guard': (_, d) => d.guard,
  'ads.updateGuard': (input, d) => {
    if (input.dailyCap > input.monthlyCap) throw invalid('The daily limit can’t be higher than the monthly limit.', { dailyCap: 'Higher than the monthly limit' })
    return (d.guard = input)
  },
  'ads.products': (_, d) => d.products.map((p) => ({ id: p.id, title: p.title, price: p.price, available: p.available, imageColor: p.color, imageUrl: null })),
  'ads.uploadMedia': ({ file }, d) => {
    const f = file as File
    const kind = f.type.startsWith('video/') ? 'video' : f.type.startsWith('image/') ? 'image' : null
    if (!kind || f.type === 'image/webp') throw invalid('Choose a JPG or PNG photo, or an MP4 or MOV video.')
    if (f.size > (kind === 'video' ? 1024 ** 3 : 30 * 1024 ** 2)) throw invalid(kind === 'video' ? 'Videos can be up to 1 GB.' : 'Photos can be up to 30 MB.')
    const asset = { id: `media_${Date.now()}`, kind, name: f.name || 'Upload', url: URL.createObjectURL(f), size: f.size } as const
    d.media.push({ ...asset })
    return asset
  },
  'ads.generateCopy': (brief, d) => {
    if (!isConnected(d, 'meta_ads')) throw conflict('Connect Meta Ads in Integrations first.')
    if (!aiConnected(d)) throw conflict('Connect an AI provider in Integrations to write ad text.')
    if (!automationOn(d, 'ads.copy')) throw conflict('Turn on “Write ad text with AI” in Automations to use this.')
    const p = d.products.find((x) => x.id === brief.productId)
    if (!p) throw notFound('product')
    const name = p.title.toLowerCase()
    const price = brief.price.toFixed(2)
    return {
      primaryTexts: [
        `Bring calm to every room with our ${name}. Made from natural materials, packed by hand — ${price} with free UK delivery over 60.`,
        `The ${name} our customers keep coming back for. Simple, natural, built to last. Order today, delivered in 2–3 days.`,
        `Small change, big difference: the ${name} from ${d.business.name}. Cash on delivery available.`
      ],
      headlines: [`${p.title} — ${price}`, `Natural, handmade ${name}`, 'Delivered in 2–3 days'],
      descriptions: ['Free UK delivery over 60', 'Cash on delivery available', 'Easy 30-day returns'],
      audience: { summary: 'Home and interior lovers, 25–54, in your selected countries', ageMin: 25, ageMax: 54, interests: ['Interior design', 'Home decor', 'Scandinavian design', 'Sustainable living'] },
      tips: ['Video ads with the product in a real room usually cost less per sale.', `Start with ${Math.max(10, Math.round(brief.dailyBudget))} a day for 5–7 days before judging results.`]
    }
  },
  'ads.createCampaign': (input, d) => {
    if (!isConnected(d, 'meta_ads')) throw conflict('Connect Meta Ads in Integrations first.')
    const id = `cmp_${Date.now()}`
    let status: Campaign['status'] = 'draft'
    let message = 'Saved as a draft. You can publish it from Ads at any time.'
    if (input.action === 'publish') {
      const activeBudget = d.campaigns.filter((x) => x.status === 'active' || x.status === 'in_review').reduce((s, x) => s + x.dailyBudget, 0)
      if (activeBudget + input.dailyBudget > d.guard.dailyCap) {
        throw conflict(`Publishing would raise daily ad spend to ${(activeBudget + input.dailyBudget).toFixed(0)}, above your limit of ${d.guard.dailyCap.toFixed(0)}. Lower the budget or change your spending limits.`)
      }
      status = 'in_review'
      message = 'Sent to Meta. It starts once Meta approves the ad, usually within a day.'
    }
    const end = new Date()
    end.setDate(end.getDate() + input.durationDays)
    const c: MockDb['campaigns'][number] = { id, name: input.name, objective: input.objective, status, dailyBudget: input.dailyBudget, startedAt: status === 'draft' ? null : nowIso(), endsAt: end.toISOString() }
    d.campaigns.unshift(c)
    const today = dayKey(new Date())
    return { campaign: campaignRow(d, c, { from: today, to: today }), message }
  },

  /* ai */
  'ai.knowledge': (_, d) => d.knowledge,
  'ai.createKnowledge': (input, d) => {
    const item = { id: `kn_${Date.now()}`, ...input, source: 'manual' as const, fileName: null, updatedAt: nowIso() }
    d.knowledge.unshift(item)
    return item
  },
  'ai.updateKnowledge': ({ id, ...rest }, d) => {
    const item = d.knowledge.find((k) => k.id === id)
    if (!item) throw notFound('entry')
    return Object.assign(item, rest, { updatedAt: nowIso() })
  },
  'ai.deleteKnowledge': ({ id }, d) => ((d.knowledge = d.knowledge.filter((k) => k.id !== id)), { ok: true }),
  'ai.importDocument': async ({ file }, d) => {
    const f = file as File
    if (!/\.(txt|md|csv)$/i.test(f.name)) throw invalid('Sample mode reads text files only (TXT, MD, CSV). The NEXORA server also reads PDF and Word files.')
    const content = (await f.text()).trim()
    if (!content) throw invalid('This file has no text in it.')
    const item = { id: `kn_${Date.now()}`, kind: 'document' as const, title: f.name.replace(/\.[^.]+$/, ''), content: content.slice(0, KNOWLEDGE_MAX), source: 'document' as const, fileName: f.name, enabled: true, updatedAt: nowIso() }
    d.knowledge.unshift(item)
    return item
  },
  'ai.settings': (_, d) => d.support,
  'ai.updateSettings': (input, d) => {
    if (input.provider.primary && !isConnected(d, input.provider.primary)) throw invalid(`Connect ${kindName(input.provider.primary)} in Integrations before choosing it.`)
    return (d.support = input)
  },
  'ai.testReply': ({ message }, d) => {
    const primary = d.support.provider.primary
    if (!primary || !isConnected(d, primary)) throw conflict('Connect an AI provider in Integrations to test replies.')
    const s = suggestFor(d, message)
    return { reply: s.reply, sources: s.sources, escalate: s.escalate, reason: s.escalate ? 'Your hand-over rules ask for a person here.' : null, provider: kindName(primary), model: SAMPLE_MODEL }
  },
  'ai.providers': (_, d) => providers(d),
  'ai.setModel': ({ kind, model, analysisModel }, d) => {
    const i = d.integrations.find((x) => x.kind === kind)!
    Object.assign(i.settings, { model, analysisModel })
    return providers(d)
  },
  'ai.usage': ({ range }, d) => usage(d, range),

  /* assistant */
  'assistant.threads': (_, d) => d.threads.map(({ messages: _m, ...t }) => t).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  'assistant.messages': ({ id }, d) => {
    const t = d.threads.find((x) => x.id === id)
    if (!t) throw notFound('conversation')
    return t.messages
  },
  'assistant.ask': async ({ threadId, question }, d) => {
    if (!aiConnected(d)) throw conflict('Connect an AI provider in Integrations to ask the assistant.')
    await new Promise((r) => setTimeout(r, 600))
    let t = d.threads.find((x) => x.id === threadId)
    if (threadId && !t) throw notFound('conversation')
    if (!t) d.threads.unshift((t = { id: `th_${Date.now()}`, title: question.slice(0, 80), updatedAt: nowIso(), messages: [] }))
    const q = { id: `q_${Date.now()}`, role: 'owner' as const, text: question, at: nowIso(), sources: [], verified: null, unverified: [], suggestions: [], model: null }
    const a = { id: `a_${Date.now()}`, role: 'assistant' as const, at: nowIso(), ...answer(d, question) }
    t.messages.push(q, a)
    t.updatedAt = a.at
    const { messages: _m, ...thread } = t
    return { thread, question: q, answer: a }
  },
  'assistant.deleteThread': ({ id }, d) => ((d.threads = d.threads.filter((t) => t.id !== id)), { ok: true }),

  /* analytics */
  'analytics.report': ({ range, granularity }, d) => analytics(d, range, granularity),
  'analytics.export': ({ range, format }, d) => {
    const a = analytics(d, range, 'day')
    const t = a.totals
    const lines: [string, number | string | null][] = [
      ['Sales', t.sales],
      ['Orders', t.orders],
      ['Refunds and returns', t.refunds],
      ['Net revenue', t.netRevenue],
      ['Product cost', t.productCost],
      ['Gross profit', t.grossProfit ?? 'not calculated'],
      ['Shipping cost', t.shippingCost ?? 'not entered'],
      ['Cash-on-delivery fees', t.codFees],
      ['Payment fees', t.paymentFees],
      ['Ad spend', t.adSpend],
      ['Other expenses', t.expenses],
      ['Net profit', t.netProfit ?? 'not calculated'],
      ['Return on ad spend', t.roas]
    ]
    if (format === 'csv') {
      return csv([
        [`${d.business.name} report`, `${range.from} to ${range.to}`],
        [],
        ['Metric', `Value (${d.business.currency})`],
        ...lines,
        [],
        ['Product', 'Units', 'Sales', 'Cost', 'Profit'],
        ...a.products.map((p) => [p.title, p.units, p.sales, p.cost, p.profit]),
        [],
        ['Campaign', 'Spend', 'Revenue', 'ROAS', 'Purchases'],
        ...a.campaigns.map((c) => [c.name, c.spend, c.revenue, c.roas, c.purchases])
      ])
    }
    return simplePdf(`${d.business.name} — ${range.from} to ${range.to}`, [
      ...lines.map(([k, v]) => `${k}: ${v ?? '-'}`),
      '',
      ...a.completeness.missing.map((m) => `Missing: ${m.text}`),
      ...a.completeness.notes.map((n) => `Note: ${n}`),
      '',
      'Top products',
      ...a.products.slice(0, 10).map((p) => `${p.title}: ${p.units} sold, ${p.sales.toFixed(2)}`),
      '',
      'Campaigns',
      ...a.campaigns.map((c) => `${c.name}: spent ${c.spend.toFixed(2)}, revenue ${c.revenue.toFixed(2)}, ROAS ${c.roas ?? '-'}`)
    ])
  },

  'analytics.costs': (_, d) => d.costs,
  'analytics.updateCosts': (input, d) => (d.costs = input),
  'analytics.productCosts': ({ show }, d) => {
    const to = new Date()
    const from = new Date(to)
    from.setDate(from.getDate() - 90)
    const sold = new Map(period(d, { from: dayKey(from), to: dayKey(to) }).products.map((p) => [p.id, p.units]))
    return d.products
      .filter((p) => show === 'all' || (p.cost === null && p.ownerCost === null))
      .map((p) => ({ variantId: p.id, title: p.title, price: p.price, storeCost: p.cost, ownerCost: p.ownerCost, sold: sold.get(p.id) ?? 0 }))
      .sort((a, b) => b.sold - a.sold)
  },
  'analytics.setProductCost': ({ variantId, cost }, d) => {
    const p = d.products.find((x) => x.id === variantId)
    if (!p) throw notFound('product')
    p.ownerCost = cost
    return { ok: true }
  },
  'analytics.expenses': (_, d) => [...d.expenses].sort((a, b) => b.startsOn.localeCompare(a.startsOn)),
  'analytics.createExpense': (input, d) => {
    const e = { id: `exp_${Date.now()}`, ...input }
    d.expenses.push(e)
    return e
  },
  'analytics.updateExpense': (input, d) => {
    const e = d.expenses.find((x) => x.id === input.id)
    if (!e) throw notFound('expense')
    return Object.assign(e, input)
  },
  'analytics.deleteExpense': ({ id }, d) => ((d.expenses = d.expenses.filter((e) => e.id !== id)), { ok: true }),
  'analytics.insights': (_, d) => d.insightsCard,
  'analytics.generateInsights': ({ range }, d) => (d.insightsCard = insights(d, range)),

  /* reports */
  'reports.list': (_, d) => d.reports.map(({ id, kind, title, range, createdAt, createdBy }) => ({ id, kind, title, range, createdAt, createdBy })),
  'reports.get': ({ id }, d) => findReport(d, id),
  'reports.generate': ({ kind, range }, d) => {
    const r = report(d, kind, range)
    d.reports.unshift(r)
    return r
  },
  'reports.export': ({ id, format }, d) => {
    const r = findReport(d, id)
    const rows = r.sections.flatMap((x): (string | number | null)[][] => [
      [x.title],
      ...x.figures.map((f) => [f.label, f.value ?? 'not available', f.previous]),
      ...(x.table ? [x.table.columns.map((c) => c.label), ...x.table.rows] : []),
      []
    ])
    return format === 'csv' ? csv([[r.title], [], ...rows]) : simplePdf(r.title, rows.map((x) => x.map((c) => c ?? '-').join('   ')))
  },
  'reports.delete': ({ id }, d) => ((d.reports = d.reports.filter((r) => r.id !== id)), { ok: true }),

  /* automations */
  'automations.list': (_, d) => d.automations,
  'automations.setEnabled': ({ key, enabled }, d) => {
    const def = AUTOMATIONS.find((a) => a.key === key)
    const st = d.automations.find((a) => a.key === key)
    if (!def || !st) throw notFound('automation')
    if (enabled) {
      const missing = missingRequirements(def, connectedSet(d))
      if (missing.length) throw conflict(`Connect ${missing.map((group) => group.map(kindName).join(' or ')).join(' and ')} first.`)
    }
    st.enabled = enabled
    if (!enabled) st.paused = false
    return st
  },
  'automations.setPaused': ({ key, paused }, d) => {
    const st = d.automations.find((a) => a.key === key)
    if (!st) throw notFound('automation')
    if (!st.enabled) throw conflict('Switch it on first.')
    st.paused = paused
    return st
  },
  'automations.test': ({ key }, d) => {
    const def = AUTOMATIONS.find((a) => a.key === key)
    if (!def) throw notFound('automation')
    const missing = missingRequirements(def, connectedSet(d))
    return {
      wouldRun: !missing.length,
      sample: null,
      summary: 'Sample mode: with the NEXORA server, this shows what would happen with your latest real data. Nothing was sent.',
      steps: missing.map((g) => ({ text: `Needs ${g.map(kindName).join(' or ')} connected first`, ok: false }))
    }
  },
  'automations.retryRun': ({ id }, d) => {
    const r = d.runs.find((x) => x.id === id)
    if (!r) throw notFound('run')
    if (!r.canRetry) throw conflict('This can’t be tried again.')
    return Object.assign(r, { status: 'skipped' as const, detail: 'Sample mode: nothing was actually sent.', canRetry: false, at: nowIso() })
  },
  'automations.stopRun': ({ id }, d) => {
    const r = d.runs.find((x) => x.id === id)
    if (!r) throw notFound('run')
    if (!r.canStop) throw conflict('There is nothing left to stop.')
    return Object.assign(r, { status: 'cancelled' as const, canStop: false, nextAt: null })
  },
  'automations.settings': (_, d) => d.automationSettings,
  'automations.updateSettings': (input, d) => (d.automationSettings = input),
  'automations.overview': (_, d) => {
    const since = new Date(Date.now() - 86_400_000).toISOString()
    const recent = d.runs.filter((r) => r.at >= since)
    const connected = connectedSet(d)
    const on = d.automations.filter((a) => a.enabled)
    const blocked = on.filter((a) => missingRequirements(AUTOMATIONS.find((x) => x.key === a.key)!, connected).length)
    return {
      automations: { on: on.filter((a) => !a.paused && !blocked.includes(a)).length, paused: on.filter((a) => a.paused).length, blocked: blocked.length },
      workflows: { on: d.workflows.filter((w) => w.enabled && !w.paused).length, paused: d.workflows.filter((w) => w.paused).length, total: d.workflows.length },
      last24h: { succeeded: recent.filter((r) => r.status === 'succeeded' || r.status === 'waiting_approval').length, failed: recent.filter((r) => r.status === 'failed').length, skipped: recent.filter((r) => r.status === 'skipped').length },
      scheduled: d.runs.filter((r) => r.status === 'scheduled').length,
      queue: { waiting: 0, running: 0, failed: 0 },
      workerOnline: true,
      recentFailures: d.runs.filter((r) => r.status === 'failed').slice(0, 5),
      problems: blocked.map((a) => {
        const def = AUTOMATIONS.find((x) => x.key === a.key)!
        return { kind: 'automation', name: def.title, message: `On, but can’t run: connect ${missingRequirements(def, connected).map((g) => g.map(kindName).join(' or ')).join(' and ')}.` }
      })
    }
  },
  'automations.updateConfig': ({ key, config }, d) => {
    const def = AUTOMATIONS.find((a) => a.key === key)
    const st = d.automations.find((a) => a.key === key)
    if (!def || !st) throw notFound('automation')
    for (const field of def.config) {
      const v = config[field.key]
      if (v === undefined) continue
      if (field.type === 'number' && (typeof v !== 'number' || v < field.min || v > field.max)) throw invalid(`${field.label} must be between ${field.min} and ${field.max}.`)
      if (field.type === 'whatsapp_provider' && v !== 'default' && !isConnected(d, v as IntegrationKind)) throw invalid('That WhatsApp connection isn’t connected.')
    }
    st.config = { ...st.config, ...config }
    return st
  },
  'automations.runs': (q, d) => {
    const rows = d.runs.filter((r) => (!q.key || r.key === q.key) && (q.status === 'all' || r.status === q.status))
    const start = (q.page - 1) * q.pageSize
    return { items: rows.slice(start, start + q.pageSize), total: rows.length, page: q.page, pageSize: q.pageSize }
  },

  'workflows.list': (_, d) => d.workflows.map((w) => ({ ...w, needs: workflowNeeds(w, connectedSet(d)) })),
  'workflows.create': (input, d) => {
    checkWorkflow(input)
    const w: Workflow = { ...input, id: `wf_${Date.now().toString(36)}`, enabled: false, paused: false, lastRunAt: null, lastStatus: null, runs7d: 0, needs: workflowNeeds(input, connectedSet(d)), createdAt: nowIso() }
    d.workflows.unshift(w)
    return w
  },
  'workflows.update': ({ id, ...input }, d) => {
    const w = findWorkflow(d, id)
    checkWorkflow(input)
    const needs = workflowNeeds(input, connectedSet(d))
    if (w.enabled && needs.length) throw conflict(`Connect ${needs.join(' and ')} first, or switch the workflow off before saving.`)
    return Object.assign(w, input, { needs })
  },
  'workflows.delete': ({ id }, d) => {
    findWorkflow(d, id)
    d.workflows = d.workflows.filter((w) => w.id !== id)
    return { ok: true }
  },
  'workflows.setEnabled': ({ id, enabled }, d) => {
    const w = findWorkflow(d, id)
    const needs = workflowNeeds(w, connectedSet(d))
    if (enabled && needs.length) throw conflict(`Connect ${needs.join(' and ')} first.`)
    return Object.assign(w, { enabled, paused: false, needs })
  },
  'workflows.setPaused': ({ id, paused }, d) => {
    const w = findWorkflow(d, id)
    if (!w.enabled) throw conflict('Switch it on first.')
    return Object.assign(w, { paused })
  },
  'workflows.test': (input, d) => {
    checkWorkflow(input)
    const needs = workflowNeeds(input, connectedSet(d))
    return {
      wouldRun: !needs.length,
      sample: null,
      summary: 'Sample mode: with the NEXORA server, this shows what would happen with your latest real data. Nothing was sent.',
      steps: input.steps.map((s) => ({ text: `${ACTIONS.find((a) => a.type === s.action)!.label}${s.message ? `: “${s.message}”` : ''}`, ok: !needs.length }))
    }
  },

  /* integrations */
  'integrations.list': (_, d) => d.integrations,
  'integrations.connect': async ({ kind, credentials, settings }, d) => {
    const def = integrationDef(kind)
    const current = d.integrations.find((i) => i.kind === kind)!
    if (def.connect === 'qr') throw invalid('Scan the QR code to connect this WhatsApp number.')
    const fieldErrors: Record<string, string> = {}
    for (const f of def.fields) {
      const v = (credentials[f.key] ?? settings[f.key] ?? '').trim()
      const keepExisting = f.type === 'secret' && !v && current.credentials[f.key]?.configured
      const existingSetting = f.type === 'text' && !v && current.settings[f.key]
      if (f.required && !v && !keepExisting && !existingSetting) fieldErrors[f.key] = 'Required'
    }
    if (kind === 'shopify') {
      const domain = (settings.storeDomain ?? credentials.storeDomain ?? current.settings.storeDomain ?? '').trim()
      if (domain && !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain)) fieldErrors.storeDomain = 'Use the address ending in .myshopify.com'
    }
    if (Object.keys(fieldErrors).length) throw invalid('Some details are missing or look wrong.', fieldErrors)
    await new Promise((r) => setTimeout(r, 700))
    if (Object.values(credentials).some((v) => /invalid/i.test(v))) throw invalid(`${def.name} didn’t accept these details. Check that you copied the whole key.`)
    for (const f of def.fields) {
      const v = (credentials[f.key] ?? settings[f.key] ?? '').trim()
      if (!v) continue
      if (f.type === 'secret') current.credentials[f.key] = { configured: true, hint: `…${v.slice(-4)}`, updatedAt: nowIso() }
      else current.settings[f.key] = v
    }
    for (const [k, v] of Object.entries(settings)) if (v) current.settings[k] = v
    const s = current.settings
    current.account = s.storeDomain ?? s.adAccountId ?? s.pageId ?? s.instagramAccountId ?? s.phoneNumberId ?? s.datasetId ?? s.model ?? 'Connected'
    Object.assign(current, { status: 'connected', enabled: true, lastSyncAt: nowIso(), lastError: null })
    if (kind === 'wa_cloud' && !d.routing.defaultProvider) d.routing.defaultProvider = 'wa_cloud'
    if (isAiProvider(kind) && !d.support.provider.primary) d.support.provider.primary = kind
    return current
  },
  'integrations.disconnect': ({ kind }, d) => {
    const i = d.integrations.find((x) => x.kind === kind)!
    if (kind === 'wa_baileys') {
      d.baileys = []
      syncBaileysIntegration(d)
    }
    for (const k of Object.keys(i.credentials)) i.credentials[k] = { configured: false, hint: null, updatedAt: null }
    Object.assign(i, { status: 'disconnected', enabled: false, account: null, lastError: null })
    if (d.routing.defaultProvider === kind) d.routing.defaultProvider = kind === 'wa_cloud' && isConnected(d, 'wa_baileys') ? 'wa_baileys' : null
    // Automations that were set to send with this connection fall back to the default.
    for (const a of d.automations) if (a.config.provider === kind) a.config = { ...a.config, provider: 'default' }
    if (d.support.provider.primary === kind) d.support.provider.primary = AiProvider.options.find((k) => isConnected(d, k)) ?? null
    return i
  },
  'integrations.setEnabled': ({ kind, enabled }, d) => {
    const i = d.integrations.find((x) => x.kind === kind)!
    if (enabled && i.status !== 'connected') throw conflict(`Connect ${kindName(kind)} first.`)
    i.enabled = enabled
    return i
  },
  'integrations.test': async ({ kind }, d) => {
    const i = d.integrations.find((x) => x.kind === kind)!
    await new Promise((r) => setTimeout(r, 600))
    if (i.status !== 'connected') return { ok: false, message: `${kindName(kind)} isn’t connected yet.` }
    if (!i.enabled) return { ok: false, message: `${kindName(kind)} is switched off. Switch it on to use it.` }
    i.lastSyncAt = nowIso()
    return { ok: true, message: `${kindName(kind)} is working. Sample mode: no real request was made.` }
  },
  'integrations.choices': ({ kind }, d) => {
    const i = d.integrations.find((x) => x.kind === kind)!
    if (kind !== 'meta_ads' || i.status !== 'connected') return []
    return [
      { key: 'adAccountId', label: 'Ad account', value: i.settings.adAccountId ?? null, options: [{ value: i.settings.adAccountId ?? 'act_100200300', label: 'Sample ad account', detail: 'Sample mode' }] },
      { key: 'pageId', label: 'Facebook Page', value: i.settings.pageId ?? null, options: [{ value: i.settings.pageId ?? '100200', label: 'Sample Page', detail: 'Sample mode' }] }
    ]
  },
  'integrations.activity': ({ kind }, d) => {
    const i = d.integrations.find((x) => x.kind === kind)!
    if (i.status !== 'connected') return []
    const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
    return [
      { at: ago(2), ok: true, text: 'Sample: live update received' },
      { at: ago(35), ok: true, text: 'Sample: checked the connection' }
    ]
  },

  'whatsapp.routing': (_, d) => d.routing,
  'whatsapp.updateRouting': (input, d) => {
    if (input.defaultProvider && !isConnected(d, input.defaultProvider)) throw invalid(`${kindName(input.defaultProvider)} isn’t connected.`)
    if (input.fallbackEnabled && !(isConnected(d, 'wa_baileys') && isConnected(d, 'wa_cloud'))) throw invalid('Backup sending needs both WhatsApp connections, each with its own number.')
    return (d.routing = input)
  },
  'whatsapp.accounts': (_, d) => d.baileys,
  'whatsapp.addAccount': ({ label }, d) => {
    if (d.baileys.length >= 5) throw conflict('You can link up to 5 WhatsApp numbers.')
    const id = `wa_${Date.now()}`
    d.baileys.push({ id, label, phone: null, status: 'pairing', lastActivityAt: null, sentToday: 0, dailyLimit: 250 })
    d.pairing[id] = Date.now()
    return { accountId: id, status: 'waiting', qr: null, message: null }
  },
  'whatsapp.pairing': ({ id }, d): PairingState => {
    const acc = d.baileys.find((a) => a.id === id)
    if (!acc) throw notFound('WhatsApp number')
    if (acc.status === 'connected') return { accountId: id, status: 'connected', qr: null, message: null }
    const started = d.pairing[id]
    if (!started) return { accountId: id, status: 'expired', qr: null, message: 'The code expired. Try again.' }
    const elapsed = Date.now() - started
    if (elapsed < 1200) return { accountId: id, status: 'waiting', qr: null, message: null }
    if (elapsed < 9000) return { accountId: id, status: 'qr', qr: sampleQr(Math.floor(started / 1000)), message: 'Sample mode: this code can’t be scanned. It connects by itself in a few seconds.' }
    acc.status = 'connected'
    acc.phone = `+44 7700 900${String(200 + d.baileys.length * 7).padStart(3, '0')}`
    acc.lastActivityAt = nowIso()
    delete d.pairing[id]
    syncBaileysIntegration(d)
    const i = d.integrations.find((x) => x.kind === 'wa_baileys')!
    i.enabled = true
    return { accountId: id, status: 'connected', qr: null, message: null }
  },
  'whatsapp.reconnect': ({ id }, d) => {
    const acc = d.baileys.find((a) => a.id === id)
    if (!acc) throw notFound('WhatsApp number')
    acc.status = 'pairing'
    d.pairing[id] = Date.now()
    syncBaileysIntegration(d)
    return { accountId: id, status: 'waiting', qr: null, message: null }
  },
  'whatsapp.removeAccount': ({ id }, d) => {
    d.baileys = d.baileys.filter((a) => a.id !== id)
    delete d.pairing[id]
    syncBaileysIntegration(d)
    return { ok: true }
  },

  /* notifications */
  'notifications.settings': (_, d) => d.notificationSettings,
  'notifications.updateSettings': (input, d) => {
    if (input.whatsappEnabled && !input.recipientPhone) throw invalid('Add the phone number that should receive WhatsApp alerts.', { recipientPhone: 'Required' })
    if (input.whatsappEnabled && input.provider !== 'default' && !isConnected(d, input.provider)) throw invalid(`${kindName(input.provider)} isn’t connected.`)
    return (d.notificationSettings = input)
  },
  'notifications.sendTest': (_, d) => {
    const s = d.notificationSettings
    if (!s.whatsappEnabled) return { ok: false, message: 'Turn on WhatsApp alerts first.' }
    if (!whatsappConnected(d)) return { ok: false, message: 'Connect WhatsApp in Integrations first.' }
    return { ok: true, message: `Test alert sent to ${s.recipientPhone}. Sample mode: nothing was actually sent.` }
  },
  'notifications.feed': (_, d) => [...d.notifications].sort((a, b) => b.at.localeCompare(a.at)),
  'notifications.markAllRead': (_, d) => {
    for (const n of d.notifications) n.read = true
    return { ok: true }
  }
}

const PUBLIC: EndpointId[] = ['auth.status', 'auth.setup', 'auth.login', 'auth.forgotPassword', 'auth.resetPassword']

function sampleTransport(checkSession: boolean): Transport {
  return {
    kind: 'mock',
    async call<K extends EndpointId>(id: K, input: InputOf<K>): Promise<OutputOf<K>> {
      const endpoint = contract[id]
      const parsed = endpoint.input.safeParse(input ?? {})
      if (!parsed.success) {
        const first = parsed.error.issues[0]
        throw invalid(first?.message ?? 'Some details look wrong.', Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? ''), i.message])))
      }
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 180))
      const d = load()
      if (checkSession && !PUBLIC.includes(id) && !(d.authenticated && d.owner)) throw new ApiError('Your session has ended. Please sign in again.', 401)
      const handler = handlers[id] as (i: unknown, d: MockDb) => unknown
      try {
        const out = await handler(parsed.data, d)
        if (endpoint.kind !== 'download') {
          const check = endpoint.output.safeParse(out)
          if (!check.success) console.error(`[sample data] ${id} does not match the contract`, check.error.issues)
        }
        // Copy so screens can't mutate the sample store by accident (files are returned as-is).
        return (endpoint.kind === 'download' ? out : structuredClone(out)) as OutputOf<K>
      } finally {
        save()
      }
    }
  }
}

/** Everything from sample data, including a sample sign-in (NEXT_PUBLIC_DATA_SOURCE=mock). */
export const mockTransport = sampleTransport(true)

/**
 * Hybrid development: only endpoints the server doesn't implement yet come here. Sign-in is the
 * server's, so the sample store's own session is not checked.
 */
export const hybridMockTransport = sampleTransport(false)
