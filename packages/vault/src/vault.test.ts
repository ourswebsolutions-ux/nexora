import { describe, expect, it } from 'vitest'
import { Vault, VaultError, generateMasterKey, keyringFromConfig, secretHint } from './index'

const k1 = generateMasterKey()
const k2 = generateMasterKey()

describe('vault', () => {
  it('round-trips and never stores plaintext', () => {
    const v = new Vault(keyringFromConfig(k1))
    const secret = 'shpat_0123456789abcdef'
    const enc = v.encrypt(secret, 'b1/shopify/accessToken')
    expect(enc.toString('utf8')).not.toContain('shpat')
    expect(enc.toString('latin1')).not.toContain('0123456789')
    expect(v.decrypt(enc, 'b1/shopify/accessToken')).toBe(secret)
  })

  it('uses a fresh IV every time', () => {
    const v = new Vault(keyringFromConfig(k1))
    expect(v.encrypt('same', 'c').equals(v.encrypt('same', 'c'))).toBe(false)
  })

  it('refuses a value moved to another context (row or business)', () => {
    const v = new Vault(keyringFromConfig(k1))
    const enc = v.encrypt('secret-value', 'business-a/openai/apiKey')
    expect(() => v.decrypt(enc, 'business-b/openai/apiKey')).toThrow(VaultError)
  })

  it('detects tampering', () => {
    const v = new Vault(keyringFromConfig(k1))
    const enc = v.encrypt('secret-value', 'c')
    enc[enc.length - 1]! ^= 1
    expect(() => v.decrypt(enc, 'c')).toThrow(VaultError)
  })

  it('fails with the wrong master key', () => {
    const enc = new Vault(keyringFromConfig(k1)).encrypt('x', 'c')
    expect(() => new Vault(keyringFromConfig(k2)).decrypt(enc, 'c')).toThrow(VaultError)
  })

  it('rotates: reads old versions, re-encrypts with the current key', () => {
    const old = new Vault(keyringFromConfig(k1, 1))
    const enc = old.encrypt('rotate-me', 'c')
    const next = new Vault(keyringFromConfig(k2, 2, `1:${k1}`))
    expect(next.decrypt(enc, 'c')).toBe('rotate-me')
    const rotated = next.rotate(enc, 'c')!
    expect(Vault.versionOf(rotated)).toBe(2)
    expect(next.rotate(rotated, 'c')).toBeNull()
    expect(new Vault(keyringFromConfig(k2, 2)).decrypt(rotated, 'c')).toBe('rotate-me')
  })

  it('rejects malformed keys', () => {
    expect(() => keyringFromConfig('too-short')).toThrow(VaultError)
    expect(() => keyringFromConfig(k1, 0)).toThrow(VaultError)
  })

  it('hints only long secrets, with 4 characters', () => {
    expect(secretHint('sk-abcdefghijkl9f2c')).toBe('…9f2c')
    expect(secretHint('short')).toBeNull()
  })
})
