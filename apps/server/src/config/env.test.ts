import { describe, expect, test } from 'vitest'
import { loadConfig } from './env'

const base = {
  DATABASE_URL: 'mysql://u:p@db:3306/nexora',
  NEXORA_MASTER_KEY: 'a'.repeat(44),
  PUBLIC_URL: 'http://localhost:3000'
}

describe('configuration', () => {
  test('missing secrets stop startup with a readable list', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*NEXORA_MASTER_KEY[\s\S]*PUBLIC_URL/)
  })

  test('development defaults: insecure cookie allowed, docs on', () => {
    const c = loadConfig(base)
    expect(c.cookieSecure).toBe(false)
    expect(c.apiDocs).toBe(true)
    expect(c.allowedOrigins).toEqual(['http://localhost:3000'])
    expect(c.mailEnabled).toBe(false)
  })

  test('production requires https and secure cookies, and turns docs off', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/https/)
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'https://n.example', COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/)
    const c = loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_URL: 'https://n.example' })
    expect(c.cookieSecure).toBe(true)
    expect(c.apiDocs).toBe(false)
  })

  test('extra origins are normalised and de-duplicated', () => {
    const c = loadConfig({ ...base, CORS_ORIGINS: 'tauri://localhost, http://localhost:3000/ ' })
    expect(c.allowedOrigins).toEqual(['http://localhost:3000', 'tauri://localhost'])
  })

  test('blank lines from .env.example count as unset', () => {
    const c = loadConfig({ ...base, INTERNAL_TOKEN: '', API_DOCS: '', SMTP_URL: '', JOBS_DATABASE_URL: '' })
    expect(c.INTERNAL_TOKEN).toBeUndefined()
    expect(c.JOBS_DATABASE_URL).toBeUndefined()
    expect(c.apiDocs).toBe(true)
  })

  test('only MySQL URLs are accepted', () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: 'postgres://u:p@h/db' })).toThrow(/DATABASE_URL/)
  })
})
