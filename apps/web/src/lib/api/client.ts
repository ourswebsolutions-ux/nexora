import { LIVE_INTEGRATIONS, LIVE_ONLY_ENDPOINTS, SERVER_ENDPOINTS, type EndpointId, type InputOf, type IntegrationKind, type OutputOf } from '@nexora/shared'
import { httpTransport } from './http'
import type { Transport } from './types'

/**
 * Where each endpoint's data comes from, chosen at build time by NEXT_PUBLIC_DATA_SOURCE:
 *
 * - `api`    (production): everything goes to the NEXORA server. Endpoints of later phases answer
 *            501 and their screens say the feature arrives in a later update.
 * - `hybrid` (development, default): endpoints the server already implements go to the server —
 *            sign-in, business, settings, integrations, automations, Shopify orders… The rest (inbox,
 *            ads, analytics) still come from labelled sample data until their phase lands.
 * - `mock`   (front-end only work): everything comes from in-browser sample data.
 *
 * The value is inlined at build time: in production builds both sample-data conditions are a
 * constant `false` and the bundler drops the sample-data module. `npm run build` verifies this
 * (scripts/verify-no-mock.mjs).
 */
const SOURCE = process.env.NEXT_PUBLIC_DATA_SOURCE
export const DATA_SOURCE: 'api' | 'hybrid' | 'mock' = SOURCE === 'mock' ? 'mock' : SOURCE === 'hybrid' ? 'hybrid' : 'api'

/** True whenever any screen may show sample data (never in production). */
export const USING_SAMPLE_DATA = SOURCE === 'mock' || SOURCE === 'hybrid'

/** Does this endpoint's data come from sample data in this build? */
export function isSampleEndpoint(id: EndpointId): boolean {
  if (SOURCE === 'mock') return true
  if (SOURCE === 'hybrid') return !SERVER_ENDPOINTS.has(id) && !LIVE_ONLY_ENDPOINTS.has(id)
  return false
}

/**
 * Can this endpoint actually do its job in this build? False for actions that need a live
 * provider (test a connection, link WhatsApp, send a test message) before Phase 3, so their buttons
 * are hidden instead of failing. Sample data simulates them in `mock` mode only.
 */
export function isAvailable(id: EndpointId): boolean {
  return SOURCE === 'mock' || SERVER_ENDPOINTS.has(id)
}

/** Whether NEXORA can already check and use this integration with the provider (Phase 3, step by step). */
export function isLiveIntegration(kind: IntegrationKind): boolean {
  return SOURCE === 'mock' || LIVE_INTEGRATIONS.has(kind)
}

export async function call<K extends EndpointId>(id: K, input: InputOf<K>): Promise<OutputOf<K>> {
  // The env comparison is repeated inline (not via USING_SAMPLE_DATA) so the bundler can prove the
  // branch dead in production and leave the sample-data chunk out entirely.
  if ((process.env.NEXT_PUBLIC_DATA_SOURCE === 'mock' || process.env.NEXT_PUBLIC_DATA_SOURCE === 'hybrid') && isSampleEndpoint(id)) {
    const m = await import('./mock')
    const t: Transport = process.env.NEXT_PUBLIC_DATA_SOURCE === 'hybrid' ? m.hybridMockTransport : m.mockTransport
    return t.call(id, input)
  }
  return httpTransport.call(id, input)
}

export async function resetSampleData(): Promise<void> {
  if (process.env.NEXT_PUBLIC_DATA_SOURCE !== 'mock' && process.env.NEXT_PUBLIC_DATA_SOURCE !== 'hybrid') return
  const m = await import('./mock')
  m.resetMockDb()
}
