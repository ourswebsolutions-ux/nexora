import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/**
 * Credential vault: AES-256-GCM at the application layer (ported from the lead-getter vault and
 * extended with key versions and context binding).
 *
 * Stored format (binary):
 *   [0]      format byte (2)
 *   [1]      key version (1–255) — which master key encrypted this value
 *   [2..13]  12-byte random IV
 *   [14..29] 16-byte GCM auth tag
 *   [30..]   ciphertext
 *
 * Every value is bound to a context string (for example "business:abc/shopify/accessToken") as
 * GCM additional authenticated data, so a ciphertext copied into another row or another business
 * fails to decrypt instead of silently leaking.
 */
const FORMAT = 2
const HEADER = 30

export interface Keyring {
  /** Version used for new encryptions. */
  current: number
  keys: ReadonlyMap<number, Buffer>
}

export class VaultError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VaultError'
  }
}

/**
 * Builds the keyring from configuration.
 * - `currentKey`: base64 of 32 random bytes (NEXORA_MASTER_KEY).
 * - `currentVersion`: its version number (NEXORA_MASTER_KEY_VERSION, default 1).
 * - `previous`: "1:base64,2:base64" — older keys kept only to read values not yet re-encrypted.
 */
export function keyringFromConfig(currentKey: string, currentVersion = 1, previous = ''): Keyring {
  const keys = new Map<number, Buffer>()
  const add = (version: number, b64: string) => {
    if (!Number.isInteger(version) || version < 1 || version > 255) throw new VaultError(`Invalid key version ${version}`)
    const key = Buffer.from(b64.trim(), 'base64')
    if (key.length !== 32) throw new VaultError(`Master key version ${version} must be 32 bytes (base64-encoded)`)
    keys.set(version, key)
  }
  for (const part of previous.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [v, k] = part.split(':')
    add(Number(v), k ?? '')
  }
  add(currentVersion, currentKey)
  return { current: currentVersion, keys }
}

export function generateMasterKey(): string {
  return randomBytes(32).toString('base64')
}

export class Vault {
  constructor(private readonly keyring: Keyring) {
    if (!keyring.keys.has(keyring.current)) throw new VaultError('The current master key is missing from the keyring')
  }

  get currentVersion(): number {
    return this.keyring.current
  }

  encrypt(plain: string, context: string): Buffer {
    const key = this.keyring.keys.get(this.keyring.current)!
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(context, 'utf8'))
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return Buffer.concat([Buffer.from([FORMAT, this.keyring.current]), iv, cipher.getAuthTag(), body])
  }

  decrypt(data: Uint8Array, context: string): string {
    const b = Buffer.from(data)
    if (b.length < HEADER || b[0] !== FORMAT) throw new VaultError('Unknown secret format')
    const version = b[1]!
    const key = this.keyring.keys.get(version)
    if (!key) throw new VaultError(`Master key version ${version} is not configured`)
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(2, 14))
      decipher.setAAD(Buffer.from(context, 'utf8'))
      decipher.setAuthTag(b.subarray(14, HEADER))
      return Buffer.concat([decipher.update(b.subarray(HEADER)), decipher.final()]).toString('utf8')
    } catch {
      throw new VaultError('Secret could not be decrypted (wrong key or context, or the value was altered)')
    }
  }

  /** Key version a stored value was encrypted with (for rotation). */
  static versionOf(data: Uint8Array): number {
    const b = Buffer.from(data)
    if (b.length < HEADER || b[0] !== FORMAT) throw new VaultError('Unknown secret format')
    return b[1]!
  }

  /** Re-encrypts with the current key; returns null when already current. */
  rotate(data: Uint8Array, context: string): Buffer | null {
    if (Vault.versionOf(data) === this.keyring.current) return null
    return this.encrypt(this.decrypt(data, context), context)
  }
}

/**
 * The only part of a secret that is ever shown: its last 4 characters, and only when the secret is
 * long enough that 4 characters reveal little. Short secrets get no hint.
 */
export function secretHint(plain: string): string | null {
  const v = plain.trim()
  return v.length >= 12 ? `…${v.slice(-4)}` : null
}
