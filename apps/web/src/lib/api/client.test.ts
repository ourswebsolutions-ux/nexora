import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIVE_ONLY_ENDPOINTS, SERVER_ENDPOINTS, contract, type EndpointId } from '@nexora/shared'

async function loadWith(source: string) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_DATA_SOURCE', source)
  return import('./client')
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('where data comes from', () => {
  it('production (api): never sample data', async () => {
    const c = await loadWith('api')
    expect(c.USING_SAMPLE_DATA).toBe(false)
    expect(c.isSampleEndpoint('orders.list')).toBe(false)
    expect(c.isSampleEndpoint('auth.login')).toBe(false)
    expect(c.isAvailable('whatsapp.pairing')).toBe(true)
    expect(c.isAvailable('workflows.create')).toBe(true)
    for (const kind of ['shopify', 'meta_ads', 'wa_cloud', 'wa_baileys', 'openai', 'gemini', 'claude'] as const) expect(c.isLiveIntegration(kind), kind).toBe(true)
  })

  it('hybrid: everything the server implements is real; live-only actions are never simulated', async () => {
    const c = await loadWith('hybrid')
    for (const id of SERVER_ENDPOINTS) expect(c.isSampleEndpoint(id), id).toBe(false)
    for (const id of LIVE_ONLY_ENDPOINTS) {
      expect(c.isSampleEndpoint(id), id).toBe(false)
      expect(c.isAvailable(id), id).toBe(false)
    }
    expect(c.isSampleEndpoint('orders.list')).toBe(false)
    // Since Phase 5 the server answers every endpoint, so nothing real is mixed with sample data.
    for (const id of Object.keys(contract) as EndpointId[]) expect(c.isSampleEndpoint(id), id).toBe(false)
  })

  it('mock: everything is sample data and simulated', async () => {
    const c = await loadWith('mock')
    expect(c.isSampleEndpoint('auth.login')).toBe(true)
    expect(c.isAvailable('integrations.test')).toBe(true)
    expect(c.isLiveIntegration('meta_ads')).toBe(true)
  })
})
