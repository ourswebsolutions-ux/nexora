import type { PrismaClient } from '@nexora/db'

/** The "WhatsApp (linked phone)" connection follows its numbers: connected when at least one is. */
export async function syncLinkedPhones(db: PrismaClient, businessId: string): Promise<void> {
  const rows = await db.channel.findMany({ where: { businessId, kind: 'wa_baileys', status: { not: 'removed' } }, orderBy: { createdAt: 'asc' } })
  const on = rows.filter((r) => r.status === 'connected')
  const bad = rows.find((r) => r.status === 'error' || r.status === 'logged_out')
  const status = on.length ? ('connected' as const) : bad ? ('error' as const) : rows.some((r) => r.status === 'pairing') ? ('connecting' as const) : ('disconnected' as const)
  const account = on.map((r) => (r.phone ? `+${r.phone}` : r.label)).join(', ').slice(0, 191) || null
  const lastError = bad ? `${bad.label}: ${bad.lastError ?? 'it stopped working.'}`.slice(0, 500) : null
  const before = await db.integration.findUnique({ where: { businessId_kind: { businessId, kind: 'wa_baileys' } }, select: { status: true } })
  if (!before && !rows.length) return
  const data = { status, account, lastError, ...(status === 'connected' ? { checkedAt: new Date() } : {}) }
  await db.integration.upsert({
    where: { businessId_kind: { businessId, kind: 'wa_baileys' } },
    create: { businessId, kind: 'wa_baileys', enabled: true, settings: {}, ...data },
    // Linking a number after everything was removed switches the connection on again; otherwise the owner's switch stays.
    update: { ...data, ...(before?.status === 'disconnected' && status !== 'disconnected' ? { enabled: true } : {}) }
  })
}
