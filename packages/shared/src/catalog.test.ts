import { describe, expect, it } from 'vitest'
import { AUTOMATIONS, AUTOMATION_GROUPS, missingRequirements } from './catalog/automations'
import { INTEGRATIONS } from './catalog/integrations'
import { OWNER_EVENTS } from './catalog/notifications'
import { IntegrationKind, OwnerEvent, buildPath, contract } from './index'

describe('catalogs', () => {
  it('has unique automation keys in known groups', () => {
    const keys = AUTOMATIONS.map((a) => a.key)
    expect(new Set(keys).size).toBe(keys.length)
    const groups = new Set(AUTOMATION_GROUPS.map((g) => g.id))
    for (const a of AUTOMATIONS) expect(groups.has(a.group)).toBe(true)
  })

  it('describes every integration kind exactly once', () => {
    expect(INTEGRATIONS.map((i) => i.kind).sort()).toEqual([...IntegrationKind.options].sort())
  })

  it('describes every owner event exactly once', () => {
    expect(OWNER_EVENTS.map((e) => e.key).sort()).toEqual([...OwnerEvent.options].sort())
  })

  it('only requires integrations that exist', () => {
    const kinds = new Set<string>(IntegrationKind.options)
    for (const a of AUTOMATIONS) for (const group of a.requires) for (const k of group) expect(kinds.has(k)).toBe(true)
  })

  it('reports unmet "any of" requirement groups', () => {
    const def = AUTOMATIONS.find((a) => a.key === 'orders.confirmation')!
    expect(missingRequirements(def, new Set(['shopify']))).toEqual([['wa_baileys', 'wa_cloud']])
    expect(missingRequirements(def, new Set(['shopify', 'wa_cloud']))).toEqual([])
  })
})

describe('contract', () => {
  it('has unique method + path pairs', () => {
    const seen = Object.values(contract).map((e) => `${e.method} ${e.path}`)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('fills path parameters and keeps the rest', () => {
    expect(buildPath('/orders/:id/cancel', { id: 'o 1', reason: 'x' })).toEqual({ path: '/orders/o%201/cancel', rest: { reason: 'x' } })
    expect(() => buildPath('/orders/:id', {})).toThrow(/Missing path parameter/)
  })
})
