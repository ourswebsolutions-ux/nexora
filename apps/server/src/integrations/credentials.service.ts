import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import type { CredentialState, IntegrationKind } from '@nexora/shared'
import { Vault, secretHint } from '@nexora/vault'
import { bytes } from '@nexora/db'
import { authContext } from '../messaging/channels/baileys-auth'
import { PrismaService, VAULT } from '../core/providers'

/** Ciphertext is bound to its owner: moved to another business or field, it won't decrypt. */
/** Name prefix of tokens NEXORA was issued by a provider (as opposed to keys the owner entered). */
export const ISSUED = 'issued.'

export const credentialContext = (businessId: string, kind: IntegrationKind, name: string) => `${businessId}/${kind}/${name}`

/**
 * The only code that touches credential plaintext. Values are encrypted before they reach the
 * database and decrypted only inside the server, for the integration that needs them (Phase 3).
 * Nothing here is reachable from a controller that returns plaintext.
 */
@Injectable()
export class CredentialsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(VAULT) private readonly vault: Vault
  ) {}

  async store(tx: Prisma.TransactionClient, businessId: string, integrationId: string, kind: IntegrationKind, values: Record<string, string>): Promise<string[]> {
    const names: string[] = []
    for (const [name, plain] of Object.entries(values)) {
      const ciphertext = bytes(this.vault.encrypt(plain, credentialContext(businessId, kind, name)))
      const data = { ciphertext, keyVersion: this.vault.currentVersion, hint: secretHint(plain) }
      await tx.credential.upsert({
        where: { integrationId_name: { integrationId, name } },
        create: { integrationId, name, ...data },
        update: data
      })
      names.push(name)
    }
    return names
  }

  async removeAll(tx: Prisma.TransactionClient, integrationId: string): Promise<number> {
    return (await tx.credential.deleteMany({ where: { integrationId } })).count
  }

  /** Masked view for the API: configured / hint / updatedAt. */
  static states(rows: { name: string; hint: string | null; updatedAt: Date }[], names: string[]): Record<string, CredentialState> {
    const byName = new Map(rows.map((r) => [r.name, r]))
    return Object.fromEntries(
      names.map((n) => {
        const r = byName.get(n)
        return [n, r ? { configured: true, hint: r.hint, updatedAt: r.updatedAt.toISOString() } : { configured: false, hint: null, updatedAt: null }]
      })
    )
  }

  /** Server-side only: plaintext credentials the owner entered, for calling the provider. */
  async reveal(businessId: string, kind: IntegrationKind): Promise<Record<string, string>> {
    const integration = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } }, include: { credentials: true } })
    if (!integration) return {}
    return Object.fromEntries(
      integration.credentials.filter((c) => !c.name.startsWith(ISSUED)).map((c) => [c.name, this.vault.decrypt(c.ciphertext, credentialContext(businessId, kind, c.name))])
    )
  }

  /*
   * Issued tokens: short-lived tokens NEXORA obtains from a provider itself (e.g. Shopify's 24-hour
   * token). Encrypted like any credential, never listed in the API, and removed whenever the owner
   * changes the connection.
   */

  async readIssued(businessId: string, kind: IntegrationKind, name: string): Promise<{ value: string; expiresAt: Date | null } | null> {
    const row = await this.db.credential.findFirst({ where: { name: ISSUED + name, integration: { businessId, kind } } })
    if (!row) return null
    try {
      return { value: this.vault.decrypt(row.ciphertext, credentialContext(businessId, kind, ISSUED + name)), expiresAt: row.expiresAt }
    } catch {
      return null
    }
  }

  async saveIssued(businessId: string, kind: IntegrationKind, name: string, value: string, expiresAt: Date): Promise<void> {
    const integration = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } }, select: { id: true } })
    if (!integration) return
    const full = ISSUED + name
    const data = { ciphertext: bytes(this.vault.encrypt(value, credentialContext(businessId, kind, full))), keyVersion: this.vault.currentVersion, hint: null, expiresAt }
    await this.db.credential.upsert({ where: { integrationId_name: { integrationId: integration.id, name: full } }, create: { integrationId: integration.id, name: full, ...data }, update: data })
  }

  async clearIssued(businessId: string, kind: IntegrationKind, tx?: Prisma.TransactionClient): Promise<void> {
    await (tx ?? this.db).credential.deleteMany({ where: { name: { startsWith: ISSUED }, integration: { businessId, kind } } })
  }

  /** Re-encrypts values written with an older master key. Returns how many changed. */
  async rotateAll(): Promise<number> {
    let changed = 0
    const rows = await this.db.credential.findMany({ include: { integration: { select: { businessId: true, kind: true } } } })
    for (const r of rows) {
      const next = this.vault.rotate(r.ciphertext, credentialContext(r.integration.businessId, r.integration.kind as IntegrationKind, r.name))
      if (!next) continue
      await this.db.credential.update({ where: { id: r.id }, data: { ciphertext: bytes(next), keyVersion: this.vault.currentVersion } })
      changed++
    }
    // Linked WhatsApp sessions.
    for (const channel of await this.db.channel.findMany({ where: { kind: 'wa_baileys', authKeys: { some: {} } }, select: { id: true, businessId: true } })) {
      for (const k of await this.db.baileysAuthKey.findMany({ where: { channelId: channel.id } })) {
        const next = this.vault.rotate(k.ciphertext, authContext(channel.businessId, channel.id, Buffer.from(k.key).toString('utf8')))
        if (!next) continue
        await this.db.baileysAuthKey.update({ where: { channelId_key: { channelId: channel.id, key: k.key } }, data: { ciphertext: bytes(next) } })
        changed++
      }
    }
    return changed
  }
}
