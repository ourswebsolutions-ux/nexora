import { describe, expect, it } from 'vitest'
import { normalizeServerUrl } from './serverUrl'

describe('desktop connection addresses', () => {
  it('reduces a server address to its https origin', () => {
    expect(normalizeServerUrl('vps', ' https://nexora.example.com/orders/ ')).toEqual({ url: 'https://nexora.example.com', error: null })
    expect(normalizeServerUrl('vps', 'nexora.example.com')).toEqual({ url: 'https://nexora.example.com', error: null })
  })

  it('refuses plain http, this computer and credentials for a server', () => {
    expect(normalizeServerUrl('vps', 'http://nexora.example.com').error).toMatch(/https/)
    expect(normalizeServerUrl('vps', 'https://127.0.0.1').error).toMatch(/This computer/)
    expect(normalizeServerUrl('vps', 'https://me:pw@nexora.example.com').error).toMatch(/sign in/)
    expect(normalizeServerUrl('vps', '').error).toMatch(/server’s address/)
    expect(normalizeServerUrl('vps', 'https://exa mple').error).toMatch(/web address/)
  })

  it('local mode only connects to this computer', () => {
    expect(normalizeServerUrl('local', '127.0.0.1:4000')).toEqual({ url: 'http://127.0.0.1:4000', error: null })
    expect(normalizeServerUrl('local', 'http://localhost:4000/')).toEqual({ url: 'http://localhost:4000', error: null })
    expect(normalizeServerUrl('local', 'http://[::1]:4000')).toEqual({ url: 'http://[::1]:4000', error: null })
    expect(normalizeServerUrl('local', 'http://192.168.1.20:4000').error).toMatch(/only connects to this computer/)
    expect(normalizeServerUrl('local', 'file:///etc/passwd').error).toMatch(/http/)
  })
})
