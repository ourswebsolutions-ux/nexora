import { describe, expect, test } from 'vitest'
import { isDatabaseUnavailable } from '@nexora/db'
import { describeDevice } from '../auth/sessions.service'
import { can, PERMISSIONS } from '../auth/permissions'
import { decodeInput } from './contract'

describe('decodeInput (query strings → contract input)', () => {
  test('GET objects arrive JSON-encoded, primitives as text', () => {
    const v = decodeInput('automations.runs', { method: 'GET', query: { page: '2', pageSize: '25' }, body: undefined, params: {} }) as Record<string, unknown>
    expect(v.page).toBe(2)
    expect(v.pageSize).toBe(25)
  })

  test('path params win over body fields (no id smuggling)', () => {
    const v = decodeInput('ai.updateKnowledge', {
      method: 'PUT',
      query: {},
      body: { id: 'from-body', kind: 'policy', title: 'Returns', content: 'Within 14 days' },
      params: { id: 'from-path-0000-0000' }
    }) as { id: string }
    expect(v.id).toBe('from-path-0000-0000')
  })

  test('invalid input throws a validation error with field names', () => {
    try {
      decodeInput('auth.login', { method: 'POST', query: {}, body: { email: 'x' }, params: {} })
      throw new Error('expected a validation error')
    } catch (e) {
      const err = e as { status: number; fieldErrors: Record<string, string> }
      expect(err.status).toBe(400)
      expect(Object.keys(err.fieldErrors)).toContain('email')
    }
  })
})

describe('permissions', () => {
  test('the owner holds every permission', () => {
    for (const p of PERMISSIONS) expect(can('OWNER', p)).toBe(true)
  })
})

describe('describeDevice', () => {
  test('turns user agents into plain names', () => {
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36')).toBe('Chrome on Windows')
    expect(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iOS')
    expect(describeDevice('')).toBe('Unknown device')
  })
})

describe('isDatabaseUnavailable', () => {
  test('recognises connection failures but not query errors', () => {
    expect(isDatabaseUnavailable({ name: 'PrismaClientInitializationError' })).toBe(true)
    expect(isDatabaseUnavailable({ code: 'P1001' })).toBe(true)
    expect(isDatabaseUnavailable({ code: 'P2039', meta: { driverAdapterError: { cause: { code: 45028, cause: 'connect ECONNREFUSED 127.0.0.1:1' } } } })).toBe(true)
    expect(isDatabaseUnavailable({ code: 'P2002' })).toBe(false)
    expect(isDatabaseUnavailable(new Error('boom'))).toBe(false)
  })
})
