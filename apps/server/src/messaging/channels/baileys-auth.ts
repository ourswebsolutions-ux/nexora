import { bytes, Prisma, type PrismaClient } from '@nexora/db'
import type { Vault } from '@nexora/vault'
import type { AuthenticationState, SignalDataTypeMap, SignalKeyStore } from 'baileys'

export const authContext = (businessId: string, channelId: string, key: string) => `${businessId}/wa_baileys/${channelId}/${key}`

/** Baileys stores one small record per message for features NEXORA doesn't use (poll votes, edits). */
const NOT_KEPT = new Set(['message-secret'])
const KEY_MAX = 191

/**
 * A linked phone's session, in the database, every value encrypted and bound to its business and
 * number. Whoever holds these keys can read and send the number's messages, so they never leave
 * the server and are deleted when the phone is unlinked.
 */
export async function databaseAuth(db: PrismaClient, vault: Vault, businessId: string, channelId: string): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const { initAuthCreds, BufferJSON, proto } = await import('baileys')
  const keyBytes = (k: string) => bytes(Buffer.from(k, 'utf8'))

  const readMany = async (keys: string[]): Promise<Map<string, unknown>> => {
    const usable = keys.filter((k) => Buffer.byteLength(k) <= KEY_MAX)
    if (!usable.length) return new Map()
    const rows = await db.baileysAuthKey.findMany({ where: { channelId, key: { in: usable.map(keyBytes) } } })
    const out = new Map<string, unknown>()
    for (const r of rows) {
      const key = Buffer.from(r.key).toString('utf8')
      out.set(key, JSON.parse(vault.decrypt(r.ciphertext, authContext(businessId, channelId, key)), BufferJSON.reviver))
    }
    return out
  }
  const seal = (key: string, value: unknown) => bytes(vault.encrypt(JSON.stringify(value, BufferJSON.replacer), authContext(businessId, channelId, key)))

  // One write at a time: the newest value of a key must be the one that stays.
  let last: Promise<unknown> = Promise.resolve()
  const inOrder = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = last.then(fn, fn)
    last = next.catch(() => undefined)
    return next
  }

  const keys: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const out: { [id: string]: SignalDataTypeMap[T] } = {}
      if (NOT_KEPT.has(type)) return out
      await last
      const found = await readMany(ids.map((id) => `${type}-${id}`))
      for (const id of ids) {
        let value = found.get(`${type}-${id}`)
        if (value === undefined) continue
        if (type === 'app-state-sync-key') value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>)
        out[id] = value as SignalDataTypeMap[T]
      }
      return out
    },
    set: (data) =>
      inOrder(async () => {
        const put: [string, unknown][] = []
        const drop: string[] = []
        for (const [type, values] of Object.entries(data)) {
          if (NOT_KEPT.has(type)) continue
          for (const [id, value] of Object.entries(values ?? {})) {
            const key = `${type}-${id}`
            if (Buffer.byteLength(key) > KEY_MAX) continue
            if (value) put.push([key, value])
            else drop.push(key)
          }
        }
        await db.$transaction(async (tx) => {
          for (let i = 0; i < put.length; i += 100) {
            const rows = put.slice(i, i + 100).map(([k, v]) => Prisma.sql`(${channelId}, ${keyBytes(k)}, ${seal(k, v)})`)
            await tx.$executeRaw`INSERT INTO BaileysAuthKey (channelId, \`key\`, ciphertext) VALUES ${Prisma.join(rows)} ON DUPLICATE KEY UPDATE ciphertext = VALUES(ciphertext)`
          }
          if (drop.length) await tx.baileysAuthKey.deleteMany({ where: { channelId, key: { in: drop.map(keyBytes) } } })
        })
      })
  }

  const creds = ((await readMany(['creds'])).get('creds') as AuthenticationState['creds'] | undefined) ?? initAuthCreds()
  return {
    state: { creds, keys },
    saveCreds: () =>
      inOrder(async () => {
        const data = { ciphertext: seal('creds', creds) }
        await db.baileysAuthKey.upsert({ where: { channelId_key: { channelId, key: keyBytes('creds') } }, create: { channelId, key: keyBytes('creds'), ...data }, update: data })
      })
  }
}
