import { describe, expect, it } from 'vitest'
import { WORKFLOW_TEMPLATES, WorkflowInput, workflowMissing } from '@nexora/shared'
import { checkDraft, emptyDraft, joinWait, splitWait, summarize, waitText, withTrigger } from './draft'

const template = (key: string) => WorkflowInput.parse(WORKFLOW_TEMPLATES.find((t) => t.key === key))

describe('workflow builder', () => {
  it('opens every template as a valid draft', () => {
    for (const t of WORKFLOW_TEMPLATES) expect(checkDraft(WorkflowInput.parse(t)).errors, t.key).toEqual({})
  })

  it('shows waits in the unit people think in, without changing them', () => {
    for (const m of [0, 5, 60, 90, 1440, 4320, 43_200]) expect(joinWait(splitWait(m).amount, splitWait(m).unit)).toBe(m)
    expect(waitText(4320)).toBe('after 3 days')
    expect(waitText(60)).toBe('after 1 hour')
    expect(waitText(0)).toBe('right away')
    expect(joinWait(99, 'days')).toBe(43_200)
  })

  it('drops conditions and actions that don’t fit a new trigger', () => {
    const d = withTrigger(template('payment_thanks'), 'stock.low')
    expect(d.conditions).toEqual([])
    expect(d.steps.map((s) => s.action)).toEqual(['notify_owner'])
    const same = withTrigger(template('payment_thanks'), 'order.shipped')
    expect(same.conditions).toHaveLength(1)
    expect(same.steps[0]!.action).toBe('message_customer')
  })

  it('reports problems next to the right step', () => {
    const { data, errors } = checkDraft({ ...emptyDraft(), name: 'Test' })
    expect(data).toBeNull()
    expect(errors['steps.0']).toBe('Write the message')
    expect(checkDraft({ ...emptyDraft(), name: '' }).errors.name).toBe('Name the workflow')
    const long = emptyDraft()
    long.steps[0]!.message = 'x'.repeat(1001)
    expect(checkDraft({ ...long, name: 'Test' }).errors['steps.0']).toBeTruthy()
  })

  it('knows which connections are still missing', () => {
    expect(workflowMissing(template('payment_thanks'), new Set(['shopify']))).toEqual([['wa_baileys', 'wa_cloud']])
    expect(workflowMissing(template('payment_thanks'), new Set(['shopify', 'wa_cloud']))).toEqual([])
    // A workflow for one channel needs that channel, not just any.
    expect(workflowMissing(template('keyword_price'), new Set(['wa_baileys', 'messenger']))).toEqual([['instagram']])
    expect(workflowMissing(template('after_hours_reply'), new Set(['messenger']))).toEqual([])
    const viaCloud = template('payment_thanks')
    viaCloud.steps[0]!.provider = 'wa_cloud'
    expect(workflowMissing(viaCloud, new Set(['shopify', 'wa_baileys']))).toEqual([['wa_cloud']])
  })

  it('describes a workflow in one line', () => {
    expect(summarize(template('delivery_follow_up'))).toBe('When an order is delivered (1 condition) → send the customer a WhatsApp message after 3 days')
    expect(summarize(template('morning_pending'))).toBe('Every day at 09:00 → notify me')
  })
})
