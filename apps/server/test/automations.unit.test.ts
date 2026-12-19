import { AUTOMATIONS, OWNER_EVENTS, WORKFLOW_TEMPLATES, WorkflowInput, validateWorkflow, type OwnerNotificationSettings } from '@nexora/shared'
import { describe, expect, test } from 'vitest'
import { reportBody } from '../src/automations/actions.service'
import { customerMessage } from '../src/automations/actions.text'
import { evaluate, render } from '../src/automations/conditions'
import { HANDLERS, adVerdict } from '../src/automations/handlers'
import { addDays, localDate, localParts, nextOpening, withinHours, zonedTime } from '../src/automations/time'
import type { EngineEvent, PlanContext } from '../src/automations/types'
import { orderAutomationEvents, stockEvents } from '../src/integrations/shopify/shopify.service'
import { NotSent, sendFailure } from '../src/messaging/messaging.service'
import { ProviderError } from '../src/integrations/provider-http'

const owner = (events: Partial<OwnerNotificationSettings['events']> = {}): OwnerNotificationSettings => ({
  whatsappEnabled: false,
  provider: 'default',
  recipientPhone: '',
  events: { ...(Object.fromEntries(OWNER_EVENTS.map((e) => [e.key, e.defaultOn])) as OwnerNotificationSettings['events']), ...events },
  quietHours: { enabled: true, from: '22:00', to: '08:00' },
  dailySummaryAt: '08:00'
})

function ctx(type: EngineEvent['type'], facts: PlanContext['facts'], o: Partial<PlanContext> = {}, on: string[] = []): PlanContext {
  return {
    event: { id: 'e1', businessId: 'b1', type, subjectId: 's1', dedupeKey: `${type}:s1`, payload: {}, depth: 0, occurredAt: new Date('2026-12-09T10:00:00Z') },
    facts,
    config: {},
    owner: owner(),
    guard: { mode: 'approval', dailyCap: 100, monthlyCap: 2000, maxBudgetIncreasePct: 20 },
    hours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' },
    isOn: (k) => on.includes(k),
    ...o
  }
}

const order = (f: Record<string, unknown> = {}) => ({ 'order.cancelled': false, 'order.confirmation': 'pending', 'order.is_test': false, 'order.has_phone': true, 'order.payment': 'paid', 'order.total': 45, ...f }) as PlanContext['facts']

describe('time zones and business hours', () => {
  test('local date, weekday and time in the business time zone', () => {
    // 2026-12-09 23:30 UTC is already Thursday 10 December in Auckland (UTC+13 in summer).
    expect(localParts('Pacific/Auckland', new Date('2026-12-09T23:30:00Z'))).toEqual({ date: '2026-12-10', weekday: 4, time: '12:30' })
    expect(localParts('America/New_York', new Date('2026-12-09T03:00:00Z'))).toEqual({ date: '2026-12-08', weekday: 2, time: '22:00' })
  })

  test('the quick local date agrees with localParts, across zones and daylight saving', () => {
    for (const tz of ['Europe/London', 'Pacific/Auckland', 'America/Santiago', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Pacific/Chatham', 'UTC']) {
      for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 37 * 60_000) {
        const at = new Date(t)
        expect(localDate(tz, at)).toBe(localParts(tz, at).date)
      }
    }
  })

  test('wall-clock time to an instant, across daylight saving', () => {
    expect(zonedTime('Europe/London', '2026-07-01', '09:00').toISOString()).toBe('2026-07-01T08:00:00.000Z')
    expect(zonedTime('Europe/London', '2026-12-01', '09:00').toISOString()).toBe('2026-12-01T09:00:00.000Z')
    expect(zonedTime('Asia/Karachi', '2026-12-09', '08:00').toISOString()).toBe('2026-12-09T03:00:00.000Z')
    // 01:30 doesn't exist on 2026-03-29 in London (clocks jump 01:00 → 02:00): it lands just after the jump.
    expect(localParts('Europe/London', zonedTime('Europe/London', '2026-03-29', '01:30')).time).toBe('02:30')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })

  test('within business hours, and the next opening when closed', () => {
    const hours = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }
    const tz = 'Europe/Berlin'
    expect(withinHours(hours, tz, new Date('2026-12-09T10:00:00Z'))).toBe(true) // Wed 11:00
    expect(withinHours(hours, tz, new Date('2026-12-09T17:30:00Z'))).toBe(false) // Wed 18:30
    // Friday evening → Monday 09:00 Berlin.
    expect(nextOpening(hours, tz, new Date('2026-12-11T19:00:00Z')).toISOString()).toBe('2026-12-14T08:00:00.000Z')
    // Early Wednesday → the same day's opening.
    expect(nextOpening(hours, tz, new Date('2026-12-09T05:00:00Z')).toISOString()).toBe('2026-12-09T08:00:00.000Z')
    const open = new Date('2026-12-09T10:00:00Z')
    expect(nextOpening(hours, tz, open)).toBe(open)
    expect(nextOpening({ days: [], from: '09:00', to: '18:00' }, tz, open)).toBe(open)
  })
})

describe('conditions and messages', () => {
  test('every condition must hold; missing values never satisfy a comparison', () => {
    const c = [
      { field: 'order.total', op: 'gte' as const, value: 100 },
      { field: 'order.payment', op: 'eq' as const, value: 'cod' }
    ]
    expect(evaluate('order.created', c, { 'order.total': 120, 'order.payment': 'cod' }).ok).toBe(true)
    const r = evaluate('order.created', c, { 'order.total': 80, 'order.payment': 'cod' })
    expect(r).toEqual({ ok: false, failed: ['Order total is at least 100'] })
    expect(evaluate('order.created', c, { 'order.payment': 'cod' }).ok).toBe(false)
    expect(evaluate('message.received', [{ field: 'message.text', op: 'contains', value: 'PRICE' }], { 'message.text': 'what is the price?' }).ok).toBe(true)
    expect(evaluate('message.received', [{ field: 'message.first', op: 'is_true', value: null }], { 'message.first': false }).ok).toBe(false)
  })

  test('variables are filled; unknown ones become empty, never "undefined"', () => {
    expect(render('Hi {{customer_first_name}}, order {{order_number}} {{nope}}!', { customer_first_name: 'Ana', order_number: '#1042' })).toBe('Hi Ana, order #1042 !')
    expect(customerMessage({ kind: 'shipped' }, { customer_first_name: 'Ana', order_number: '#1', store_name: 'Lumen', tracking_url: 'https://t.example/1' })).toContain('Track it here: https://t.example/1')
    expect(customerMessage({ kind: 'shipped' }, { customer_first_name: 'Ana', order_number: '#1', store_name: 'Lumen', tracking_url: '' })).not.toContain('Track')
    expect(reportBody('daily', { orders_yesterday: 3, revenue_yesterday: '$90.00', ad_spend_yesterday: '$10.00', pending_orders: 1 })).toBe('Yesterday: 3 orders, $90.00 in sales. Ads spent $10.00. 1 orders wait for confirmation.')
  })

  test('every ready-made workflow is valid for its trigger', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const parsed = WorkflowInput.parse(t)
      expect(validateWorkflow(parsed), t.key).toEqual({})
    }
    const bad = WorkflowInput.parse({ name: 'Bad', trigger: 'stock.low', steps: [{ action: 'message_customer', message: 'Hi {{customer_name}}' }] })
    expect(Object.values(validateWorkflow(bad))[0]).toMatch(/isn’t possible for this trigger/)
    const badVar = WorkflowInput.parse({ name: 'Bad', trigger: 'stock.low', steps: [{ action: 'notify_owner', message: '{{order_number}} low' }] })
    expect(validateWorkflow(badVar)['steps.0']).toMatch(/isn’t available/)
  })
})

describe('built-in automations', () => {
  test('every automation switch has a handler (no switch without behaviour)', () => {
    expect(Object.keys(HANDLERS).sort()).toEqual(AUTOMATIONS.map((a) => a.key).sort())
  })

  test('order alerts follow the owner’s notification choices', () => {
    expect(HANDLERS['orders.sync']!.plan(ctx('order.created', order()))).toEqual([]) // new_order is off by default
    const on = HANDLERS['orders.sync']!.plan(ctx('order.created', order(), { owner: owner({ new_order: true }) }))
    expect(on[0]!.steps![0]).toMatchObject({ action: 'notify_owner', params: { event: 'new_order' } })
    expect(HANDLERS['orders.sync']!.plan(ctx('order.cancelled', order()))[0]!.steps![0]!.params.event).toBe('order_cancelled')
  })

  test('confirmation: one message per order, COD checks take over COD orders, skips are explained', () => {
    const confirm = HANDLERS['orders.confirmation']!
    const cod = HANDLERS['orders.cod_verification']!
    const paid = confirm.plan({ ...ctx('order.created', order()), config: { delayMinutes: 10, provider: 'wa_baileys' } })
    expect(paid[0]).toMatchObject({ runKey: 'confirm:s1', steps: [{ action: 'confirm_order', waitMinutes: 10, params: { kind: 'confirm', provider: 'wa_baileys', guard: 'pending' } }] })
    // COD order with COD checks on: only the COD check plans, with the same run key and intent.
    expect(confirm.plan(ctx('order.created', order({ 'order.payment': 'cod' }), {}, ['orders.cod_verification']))).toEqual([])
    const c = cod.plan(ctx('order.created', order({ 'order.payment': 'cod' })))
    expect(c[0]!.runKey).toBe('confirm:s1')
    expect(c[0]!.steps![0]!.params.intent).toBe(paid[0]!.steps![0]!.params.intent)
    expect(confirm.plan(ctx('order.created', order({ 'order.has_phone': false })))[0]!.skip).toMatch(/no phone number/)
    expect(confirm.plan(ctx('order.created', order({ 'order.is_test': true })))[0]!.skip).toMatch(/Test order/)
    expect(confirm.plan(ctx('order.created', order({ 'order.cancelled': true })))).toEqual([])
  })

  test('reminders: only when a confirmation is asked, each guarded, ending with "No response"', () => {
    const h = HANDLERS['orders.reminders']!
    expect(h.plan(ctx('order.created', order()))).toEqual([])
    const r = h.plan({ ...ctx('order.created', order(), {}, ['orders.confirmation']), config: { afterHours: 6, maxReminders: 2 } })
    expect(r[0]!.steps!.map((s) => [s.action, s.waitMinutes, s.params.guard])).toEqual([
      ['confirm_order', 360, 'awaiting_reply'],
      ['confirm_order', 360, 'awaiting_reply'],
      ['mark_no_response', 360, 'awaiting_reply']
    ])
  })

  test('low stock alerts at the owner’s threshold, once per product per day', () => {
    const h = HANDLERS['business.inventory_alerts']!
    expect(h.plan({ ...ctx('stock.low', { 'stock.available': 6 }), config: { threshold: 5 } })).toEqual([])
    const r = h.plan({ ...ctx('stock.low', { 'stock.available': 2 }), config: { threshold: 5 } })
    expect(r[0]!.runKey).toBe('low:s1:2026-12-09')
  })

  test('spending alerts at the chosen share of each limit; nothing without limits', () => {
    const h = HANDLERS['business.spend_alerts']!
    const facts = { 'spend.today': 85, 'spend.month': 500, today: '2026-12-09' }
    expect(h.plan({ ...ctx('ads.synced', facts), config: { atPercent: 80 } }).map((r) => r.runKey)).toEqual(['spend-day:2026-12-09'])
    expect(h.plan({ ...ctx('ads.synced', facts, { guard: { mode: 'approval', dailyCap: 0, monthlyCap: 0, maxBudgetIncreasePct: 20 } }), config: { atPercent: 80 } })).toEqual([])
  })

  test('ad suggestions: pause without sales, more budget for strong campaigns within the owner’s limit', () => {
    const base = { 'campaign.status': 'active', 'campaign.budget_level': 'campaign', 'campaign.daily_budget': 20, 'campaign.days_running': 10 }
    expect(adVerdict(ctx('campaign.results', { ...base, 'campaign.spend_7d': 70, 'campaign.purchases_7d': 0 }))).toMatchObject({ kind: 'pause' })
    expect(adVerdict(ctx('campaign.results', { ...base, 'campaign.spend_7d': 30, 'campaign.purchases_7d': 0 }))).toBeNull() // not enough spend to judge
    expect(adVerdict(ctx('campaign.results', { ...base, 'campaign.spend_7d': 100, 'campaign.purchases_7d': 5, 'campaign.roas_7d': 4 }))).toEqual({ kind: 'increase', to: 24, reason: expect.any(String) })
    const strict = ctx('campaign.results', { ...base, 'campaign.spend_7d': 100, 'campaign.purchases_7d': 5, 'campaign.roas_7d': 4 }, { guard: { mode: 'automatic', dailyCap: 100, monthlyCap: 2000, maxBudgetIncreasePct: 10 } })
    expect(adVerdict(strict)).toMatchObject({ to: 22 })
    expect(adVerdict(ctx('campaign.results', { ...base, 'campaign.days_running': 1, 'campaign.spend_7d': 70, 'campaign.purchases_7d': 0 }))).toBeNull()
    // "Find ways to improve ads" never changes a budget by itself.
    const rec = HANDLERS['ads.recommendations']!.plan(ctx('campaign.results', { ...base, 'campaign.spend_7d': 100, 'campaign.purchases_7d': 5, 'campaign.roas_7d': 4 }))
    expect(rec[0]!.steps![0]!.params.suggestOnly).toBe(true)
  })

  test('automatic pause only for running campaigns past the owner’s amount', () => {
    const h = HANDLERS['ads.auto_pause']!
    const f = { 'campaign.status': 'active', 'campaign.spend_7d': 40, 'campaign.purchases_7d': 0 }
    expect(h.plan({ ...ctx('campaign.results', f), config: { spendWithoutSale: 30 } })[0]!.steps![0]!.action).toBe('pause_campaign')
    expect(h.plan({ ...ctx('campaign.results', f), config: { spendWithoutSale: 50 } })).toEqual([])
    expect(h.plan({ ...ctx('campaign.results', { ...f, 'campaign.status': 'paused' }), config: { spendWithoutSale: 30 } })).toEqual([])
  })
})

describe('events from Shopify', () => {
  const now = Date.parse('2026-12-09T12:00:00Z')
  const f = (o: Partial<Parameters<typeof orderAutomationEvents>[2]> = {}) => ({
    placedAt: new Date(now - 3_600_000),
    shopifyUpdatedAt: new Date(now - 60_000),
    cancelledAt: null,
    fulfillment: 'unfulfilled' as const,
    financialStatus: 'PENDING',
    isTest: false,
    ...o
  })

  test('a new recent order raises order.created; importing old orders raises nothing (no bulk messages)', () => {
    expect(orderAutomationEvents('o1', null, f(), now).map((e) => e.dedupeKey)).toEqual(['order.created:o1'])
    expect(orderAutomationEvents('o1', null, f({ placedAt: new Date(now - 3 * 86_400_000), shopifyUpdatedAt: new Date(now - 60_000) }), now)).toEqual([])
  })

  test('payment, cancellation, shipment and delivery are raised once, on the change', () => {
    const before = { fulfillment: 'unfulfilled' as const, cancelledAt: null, financialStatus: 'PENDING' }
    expect(orderAutomationEvents('o1', before, f({ financialStatus: 'PAID' }), now).map((e) => e.type)).toEqual(['order.paid'])
    expect(orderAutomationEvents('o1', { ...before, financialStatus: 'PAID' }, f({ financialStatus: 'PAID' }), now)).toEqual([])
    expect(orderAutomationEvents('o1', before, f({ fulfillment: 'in_transit' }), now).map((e) => e.type)).toEqual(['order.shipped'])
    expect(orderAutomationEvents('o1', { ...before, fulfillment: 'in_transit' }, f({ fulfillment: 'delivered' }), now).map((e) => e.type)).toEqual(['order.delivered'])
    expect(orderAutomationEvents('o1', before, f({ cancelledAt: new Date(now - 60_000) }), now).map((e) => e.type)).toEqual(['order.cancelled'])
    // An old change seen late (e.g. after reconnecting) is history, not news.
    expect(orderAutomationEvents('o1', before, f({ financialStatus: 'PAID', shopifyUpdatedAt: new Date(now - 2 * 86_400_000) }), now)).toEqual([])
  })

  test('stock drops to 100 or fewer raise one event per level', () => {
    expect(stockEvents('v1', 10, 4)[0]).toMatchObject({ type: 'stock.low', subjectId: 'v1' })
    expect(stockEvents('v1', 4, 10)).toEqual([])
    expect(stockEvents('v1', 500, 200)).toEqual([])
  })
})

describe('message delivery certainty', () => {
  test('only a refusal or NotSent counts as "not sent"; timeouts are in doubt and never repeated', () => {
    expect(sendFailure(new NotSent('socket closed', true), 'x')).toEqual({ reason: 'socket closed', retryable: true, inDoubt: false })
    expect(sendFailure(new ProviderError('rate_limited', 'Too many'), 'x')).toMatchObject({ retryable: true, inDoubt: false })
    expect(sendFailure(new ProviderError('invalid', 'Bad number'), 'x')).toMatchObject({ retryable: false, inDoubt: false })
    expect(sendFailure(new ProviderError('network', 'Timed out'), 'x')).toMatchObject({ retryable: false, inDoubt: true })
    expect(sendFailure(new Error('boom'), 'x')).toEqual({ reason: 'x', retryable: false, inDoubt: true })
  })
})
