import { hash, verify, type Algorithm } from '@node-rs/argon2'

/**
 * argon2id with the OWASP-recommended minimum (19 MiB, 2 passes, 1 lane). The parameters are
 * stored inside each hash, so they can be raised later without breaking existing passwords.
 */
const OPTIONS = { algorithm: 2 as Algorithm /* Argon2id */, memoryCost: 19_456, timeCost: 2, parallelism: 1 }

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS)
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password)
  } catch {
    return false
  }
}

/** Verifying against this when the account doesn't exist keeps sign-in timing the same either way. */
let dummy: Promise<string> | null = null
export async function burnVerify(password: string): Promise<void> {
  dummy ??= hashPassword('nexora-timing-equaliser')
  await verifyPassword(await dummy, password)
}
