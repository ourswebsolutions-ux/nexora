import { contract, LIVE_ONLY_ENDPOINTS, SERVER_ENDPOINTS, type EndpointId } from '@nexora/shared'
import { describe, expect, test } from 'vitest'
import { AdsController } from '../src/ads/ads.controller'
import { AiController } from '../src/ai/ai.controller'
import { AnalyticsController } from '../src/analytics/analytics.controller'
import { AuthController } from '../src/auth/auth.controller'
import { PERMISSION_META, PUBLIC_META } from '../src/auth/permissions'
import { AutomationsController } from '../src/automations/automations.controller'
import { WorkflowsController } from '../src/automations/workflows.controller'
import { BusinessController } from '../src/business/business.controller'
import { CommerceController } from '../src/commerce/commerce.controller'
import { ENDPOINT_META } from '../src/core/contract'
import { IntegrationsController } from '../src/integrations/integrations.controller'
import { WebhooksController } from '../src/integrations/webhooks/webhooks.controller'
import { MessagingController } from '../src/messaging/messaging.controller'
import { SettingsController } from '../src/settings/settings.controller'
import { PUBLIC_ENDPOINTS } from '../src/system/openapi'
import { SystemController } from '../src/system/system.controller'

const CONTROLLERS = [AuthController, BusinessController, IntegrationsController, AutomationsController, WorkflowsController, SettingsController, SystemController, CommerceController, AdsController, MessagingController, AiController, AnalyticsController, WebhooksController]

interface Handler {
  controller: string
  method: string
  endpoint?: EndpointId
  isPublic: boolean
  permission?: string
}

function handlers(): Handler[] {
  const out: Handler[] = []
  for (const C of CONTROLLERS) {
    for (const name of Object.getOwnPropertyNames(C.prototype)) {
      if (name === 'constructor') continue
      const fn = (C.prototype as unknown as Record<string, object>)[name]!
      out.push({
        controller: C.name,
        method: name,
        endpoint: Reflect.getMetadata(ENDPOINT_META, fn),
        isPublic: Reflect.getMetadata(PUBLIC_META, fn) === true,
        permission: Reflect.getMetadata(PERMISSION_META, fn)
      })
    }
  }
  return out
}

describe('server ↔ contract', () => {
  const bound = handlers().filter((h) => h.endpoint)

  test('every endpoint the server claims to answer has exactly one handler', () => {
    const ids = bound.map((h) => h.endpoint!)
    expect(new Set(ids).size).toBe(ids.length)
    expect([...SERVER_ENDPOINTS].sort()).toEqual([...ids].sort())
  })

  test('live-only endpoints are not implemented yet (they answer 501)', () => {
    for (const id of LIVE_ONLY_ENDPOINTS) expect(SERVER_ENDPOINTS.has(id)).toBe(false)
  })

  test('public endpoints are exactly the sign-in flow', () => {
    const pub = bound.filter((h) => h.isPublic).map((h) => h.endpoint!)
    expect(pub.sort()).toEqual([...PUBLIC_ENDPOINTS].sort())
  })

  test('every write endpoint declares a permission (the guard refuses writes without one)', () => {
    const missing = bound.filter((h) => !h.isPublic && contract[h.endpoint!].method !== 'GET' && !h.permission)
    expect(missing.map((h) => `${h.controller}.${h.method}`)).toEqual([])
  })
})
