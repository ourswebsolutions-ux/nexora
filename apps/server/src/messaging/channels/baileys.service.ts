import { Inject, Injectable } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { Prisma } from '@nexora/db'
import type { Vault } from '@nexora/vault'
import type { WAMessage, WASocket } from 'baileys'
import pino, { type Logger } from 'pino'
import { LOGGER, PrismaService, VAULT } from '../../core/providers'
import { EventsService } from '../../events/events.service'
import { IntegrationLogService } from '../../integrations/integration-log.service'
import { WorkerRequestsService } from '../../queue/worker-requests.service'
import { InboxService } from '../inbox.service'
import { MessagingService, NotSent, sendFailure, type MessageProvider } from '../messaging.service'
import { databaseAuth } from './baileys-auth'
import { syncLinkedPhones } from './linked-phones'
import { attachmentName } from './meta-messaging.service'

interface Conn {
  sock: WASocket | null
  open: boolean
  retries: number
  stopping: boolean
  timer?: NodeJS.Timeout
  /** The phone accepted the link (its identity is in the session). */
  linked: () => boolean
  /** Waits until the session is saved. */
  save: () => Promise<void>
  /** Numbers already checked to be on WhatsApp. */
  known: Set<string>
}

const LEASE_KEY = 'baileys.owner'
const LEASE_MS = 45_000
const QR_MS = 60_000
const silent = pino({ level: 'silent' })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Linked phones (the WhatsApp Web protocol, through Baileys). Lives in the worker only: one
 * connection per number, held by one worker process at a time. It behaves like a person at a
 * desk: no bulk sending, a typing pause before automatic messages, daily limits per number.
 */
@Injectable()
export class BaileysService {
  private readonly conns = new Map<string, Conn>()
  private readonly me = randomUUID()
  private lease = false
  private renew?: NodeJS.Timeout

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(VAULT) private readonly vault: Vault,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(InboxService) private readonly inbox: InboxService,
    @Inject(WorkerRequestsService) private readonly requests: WorkerRequestsService
  ) {}

  /* --------------------------------------------------------------- lifecycle ---- */

  async start(): Promise<void> {
    this.messaging.register(this.provider())
    this.requests.handle('wa_send', async (businessId, p) => {
      try {
        const channel = await this.db.channel.findFirstOrThrow({ where: { id: String(p.channelId), businessId, kind: 'wa_baileys' } })
        return { ...(await this.provider().send({ channel, to: String(p.to), text: String(p.text), byOwner: p.byOwner === true })) }
      } catch (e) {
        return { failure: sendFailure(e, 'WhatsApp didn’t confirm the message.') }
      }
    })
    this.requests.handle('wa_connect', async (businessId, p) => {
      const channel = await this.db.channel.findFirst({ where: { id: String(p.channelId), businessId, kind: 'wa_baileys' } })
      if (channel) await this.connect(channel.id, { restart: true })
      return {}
    })
    this.requests.handle('wa_remove', async (businessId, p) => {
      const channel = await this.db.channel.findFirst({ where: { id: String(p.channelId), businessId, kind: 'wa_baileys' } })
      if (channel) await this.unlink(channel.id)
      return {}
    })
    await this.keepLease()
    this.renew = setInterval(() => void this.keepLease().catch((err) => this.log.warn({ err: String(err) }, 'could not renew the WhatsApp lease')), LEASE_MS / 3)
  }

  async stop(): Promise<void> {
    clearInterval(this.renew)
    for (const id of [...this.conns.keys()]) this.close(id)
    if (this.lease) await this.db.systemSetting.deleteMany({ where: { key: LEASE_KEY, value: { path: '$.id', equals: this.me } } })
    this.lease = false
  }

  /** Two workers with the same session would knock each other off; only the lease holder connects. */
  private async keepLease(): Promise<void> {
    const had = this.lease
    this.lease = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT IGNORE INTO SystemSetting (\`key\`, value, updatedAt) VALUES (${LEASE_KEY}, '{}', ${new Date()})`
      const [row] = await tx.$queryRaw<{ value: unknown }[]>`SELECT value FROM SystemSetting WHERE \`key\` = ${LEASE_KEY} FOR UPDATE`
      const held = (typeof row?.value === 'string' ? JSON.parse(row.value) : (row?.value ?? {})) as { id?: string; until?: number }
      if (held.id && held.id !== this.me && (held.until ?? 0) > Date.now()) return false
      await tx.systemSetting.update({ where: { key: LEASE_KEY }, data: { value: { id: this.me, until: Date.now() + LEASE_MS } } })
      return true
    })
    if (this.lease && !had) {
      const saved = await this.db.channel.findMany({ where: { kind: 'wa_baileys', status: { in: ['connected', 'error'] }, authKeys: { some: {} } }, select: { id: true } })
      for (const c of saved) await this.connect(c.id).catch((err: unknown) => this.log.error({ err, channelId: c.id }, 'could not reopen a WhatsApp connection'))
    } else if (!this.lease && had) {
      this.log.warn('another worker took over the WhatsApp connections')
      for (const id of [...this.conns.keys()]) this.close(id)
    }
  }

  private close(channelId: string): void {
    const c = this.conns.get(channelId)
    if (!c) return
    c.stopping = true
    c.open = false
    clearTimeout(c.timer)
    try {
      void c.sock?.end(undefined)
    } catch {
      /* already closed */
    }
    this.conns.delete(channelId)
  }

  async connect(channelId: string, opts: { restart?: boolean } = {}): Promise<void> {
    if (!this.lease) throw new NotSent('Another NEXORA worker holds the WhatsApp connections.', true)
    const channel = await this.db.channel.findUnique({ where: { id: channelId } })
    if (!channel || channel.status === 'removed') return
    const existing = this.conns.get(channelId)
    if (existing?.sock && !opts.restart) return
    if (opts.restart) this.close(channelId)
    const conn: Conn = (!opts.restart && existing) || { sock: null, open: false, retries: 0, stopping: false, known: new Set(), linked: () => false, save: async () => undefined }
    this.conns.set(channelId, conn)

    const B = await import('baileys')
    const { state, saveCreds } = await databaseAuth(this.db, this.vault, channel.businessId, channelId)
    // WhatsApp refuses versions that are too old; the library's own one is the fallback.
    const version = await B.fetchLatestBaileysVersion().then((v) => v.version, () => undefined)
    const sock = B.makeWASocket({
      auth: { creds: state.creds, keys: B.makeCacheableSignalKeyStore(state.keys, silent) },
      logger: silent,
      browser: B.Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      emitOwnEvents: false,
      generateHighQualityLinkPreview: false,
      shouldIgnoreJid: (jid) => !jid || /@(g\.us|broadcast|newsletter)$/.test(jid),
      // A phone that couldn't decrypt a message asks for it again.
      getMessage: async (key) => {
        const m = key.id ? await this.db.message.findUnique({ where: { businessId_providerMessageId: { businessId: channel.businessId, providerMessageId: key.id } }, select: { text: true } }) : null
        return m?.text ? { conversation: m.text } : undefined
      },
      ...(version ? { version } : {})
    })
    conn.sock = sock
    conn.linked = () => !!state.creds.me
    conn.save = saveCreds
    const safely = (what: string, fn: () => Promise<void>) => void fn().catch((err: unknown) => this.log.error({ err, channelId }, what))

    sock.ev.on('creds.update', () => safely('could not save the WhatsApp session', saveCreds))
    sock.ev.on('connection.update', (u) => {
      if (this.conns.get(channelId)?.sock !== sock) return
      if (u.qr) safely('could not show the WhatsApp code', () => this.showQr(channelId, u.qr!))
      if (u.connection === 'open') safely('could not finish the WhatsApp connection', () => this.opened(channelId, conn, sock))
      if (u.connection === 'close') safely('could not handle a closed WhatsApp connection', () => this.closed(channelId, conn, u.lastDisconnect?.error, B.DisconnectReason))
    })
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages) safely('could not store a WhatsApp message', () => this.incoming(channel.businessId, channelId, sock, m))
    })
    sock.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        if (!key.fromMe || !key.id || update.status === null || update.status === undefined) continue
        const status = update.status === 0 ? 'failed' : update.status >= 4 ? 'read' : update.status === 3 ? 'delivered' : null
        if (status) safely('could not store a WhatsApp receipt', () => this.inbox.updateStatus(channel.businessId, key.id!, status, status === 'failed' ? 'WhatsApp couldn’t deliver this message.' : undefined))
      }
    })
  }

  private async showQr(channelId: string, code: string): Promise<void> {
    const QRCode = await import('qrcode')
    const qr = await (QRCode.default ?? QRCode).toDataURL(code, { margin: 1, width: 288 })
    await this.setChannel(channelId, { status: 'pairing', lastError: null, pairing: { qr, until: new Date(Date.now() + QR_MS).toISOString() } })
  }

  private async opened(channelId: string, conn: Conn, sock: WASocket): Promise<void> {
    const phone = sock.user?.id?.split('@')[0]?.split(':')[0] ?? ''
    const channel = await this.db.channel.findUniqueOrThrow({ where: { id: channelId } })
    const taken = phone ? await this.db.channel.findFirst({ where: { businessId: channel.businessId, id: { not: channelId }, phone, kind: { in: ['wa_baileys', 'wa_cloud'] }, status: { notIn: ['removed', 'disconnected', 'logged_out'] } }, select: { label: true } }) : null
    if (taken) {
      await this.unlink(channelId, `+${phone} is already connected as “${taken.label}”. A number can only be connected once.`)
      return
    }
    conn.open = true
    conn.retries = 0
    await this.setChannel(channelId, { status: 'connected', phone: phone || channel.phone, lastError: null, pairing: Prisma.DbNull, lastActivityAt: new Date() })
    void this.logs.record(channel.businessId, 'wa_baileys', { action: 'wa.connected', ok: true, durationMs: 0, message: phone ? `+${phone}` : '' })
    this.log.info({ channelId }, 'WhatsApp connected')
  }

  private async closed(channelId: string, conn: Conn, error: unknown, R: typeof import('baileys').DisconnectReason): Promise<void> {
    conn.open = false
    conn.sock = null
    if (conn.stopping) return
    const code = (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
    const channel = await this.db.channel.findUnique({ where: { id: channelId } })
    if (!channel) return
    const linked = conn.linked()
    const end = async (status: string, lastError: string) => {
      this.conns.delete(channelId)
      await this.setChannel(channelId, { status, lastError, pairing: Prisma.DbNull })
      void this.logs.record(channel.businessId, 'wa_baileys', { action: 'wa.closed', ok: false, durationMs: 0, message: lastError })
    }
    if (code === R.loggedOut || code === R.forbidden) {
      await this.db.baileysAuthKey.deleteMany({ where: { channelId } })
      return end('logged_out', code === R.forbidden ? 'WhatsApp blocked this connection. Check WhatsApp on the phone.' : 'The phone was unlinked. Scan a new code to connect it again.')
    }
    if (code === R.connectionReplaced) return end('error', 'This WhatsApp session was opened somewhere else. Reconnect to use it here.')
    if (code === R.badSession) return end('error', 'The saved WhatsApp session no longer works. Remove this number and link it again.')
    // The code ran out without being scanned: a new one is only made when the owner asks.
    if (!linked) {
      await this.db.baileysAuthKey.deleteMany({ where: { channelId } })
      return end('disconnected', 'The code expired before it was scanned. Ask for a new one.')
    }
    // WhatsApp restarts the connection right after linking; the new one must find the saved session.
    await conn.save()
    conn.retries++
    // A short gap is normal and not shown; after about a minute the owner sees it.
    if (conn.retries === 5) await this.setChannel(channelId, { status: 'error', lastError: 'WhatsApp isn’t reachable right now. NEXORA keeps trying.' })
    conn.timer = setTimeout(() => void this.connect(channelId).catch((err: unknown) => this.log.warn({ err: String(err), channelId }, 'WhatsApp reconnect failed')), code === R.restartRequired ? 300 : Math.min(300_000, 2_000 * 2 ** (conn.retries - 1)))
  }

  /** Signs out on WhatsApp's side and deletes the session. `why`: shown when it wasn't the owner's idea. */
  async unlink(channelId: string, why?: string): Promise<void> {
    const conn = this.conns.get(channelId)
    if (conn) {
      conn.stopping = true
      await Promise.race([conn.sock?.logout().catch(() => undefined), sleep(8_000)])
    }
    this.close(channelId)
    await this.db.baileysAuthKey.deleteMany({ where: { channelId } })
    await this.setChannel(channelId, why ? { status: 'error', lastError: why, pairing: Prisma.DbNull, phone: null } : { status: 'removed', lastError: null, pairing: Prisma.DbNull, phone: null })
  }

  private async setChannel(channelId: string, data: Prisma.ChannelUpdateInput): Promise<void> {
    const ch = await this.db.channel.update({ where: { id: channelId }, data })
    await syncLinkedPhones(this.db, ch.businessId)
    await this.events.publish(ch.businessId, 'whatsapp.changed', ['whatsapp.accounts', 'whatsapp.pairing', 'integrations.list', 'automations.list', 'inbox.list'])
  }

  /* --------------------------------------------------------------- messages ---- */

  private async incoming(businessId: string, channelId: string, sock: WASocket, m: WAMessage): Promise<void> {
    const jid = m.key.remoteJid ?? ''
    if (!m.key.id || !m.message || !/@(s\.whatsapp\.net|lid)$/.test(jid)) return
    const B = await import('baileys')
    const c = B.normalizeMessageContent(m.message)
    if (!c) return
    const text = c.conversation ?? c.extendedTextMessage?.text ?? c.imageMessage?.caption ?? c.videoMessage?.caption ?? c.documentMessage?.caption ?? c.buttonsResponseMessage?.selectedDisplayText ?? c.templateButtonReplyMessage?.selectedDisplayText ?? c.listResponseMessage?.title ?? null
    const attachment = attachmentName(c.imageMessage ? 'image' : c.videoMessage ? 'video' : c.audioMessage ? 'audio' : c.documentMessage ? 'document' : c.stickerMessage ? 'sticker' : c.locationMessage || c.liveLocationMessage ? 'location' : c.contactMessage || c.contactsArrayMessage ? 'contacts' : '', !!(c.imageMessage || c.videoMessage || c.audioMessage || c.documentMessage || c.stickerMessage || c.locationMessage || c.liveLocationMessage || c.contactMessage || c.contactsArrayMessage))
    // Reactions, receipts, deleted messages and the like aren't messages to answer.
    if (!text && !attachment) return
    const addresses = new Set<string>()
    for (const j of [jid, m.key.remoteJidAlt]) if (j?.endsWith('@s.whatsapp.net')) addresses.add(j.split('@')[0]!.split(':')[0]!)
    if (!addresses.size && jid.endsWith('@lid')) {
      const pn = await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => null)
      if (pn) addresses.add(pn.split('@')[0]!.split(':')[0]!)
    }
    for (const j of [jid, m.key.remoteJidAlt]) if (j?.endsWith('@lid')) addresses.add(j)
    await this.inbox.receive({ businessId, channelId, kind: 'wa_baileys', addresses: [...addresses], name: m.pushName ?? '', text, attachment, providerMessageId: m.key.id, at: new Date(Number(m.messageTimestamp ?? 0) * 1000 || Date.now()), fromBusiness: !!m.key.fromMe })
  }

  private provider(): MessageProvider {
    return {
      kind: 'wa_baileys',
      send: async ({ channel, to, text, byOwner }) => {
        const conn = this.conns.get(channel.id)
        if (!conn?.sock || !conn.open) throw new NotSent('WhatsApp is reconnecting. NEXORA will try again shortly.', true)
        const { sock } = conn
        let jid = to.includes('@') ? to : `${to}@s.whatsapp.net`
        if (!to.includes('@') && !conn.known.has(to)) {
          let hit: { exists: boolean; jid: string } | undefined
          try {
            hit = (await sock.onWhatsApp(to))?.[0]
          } catch {
            throw new NotSent('WhatsApp didn’t answer. NEXORA will try again shortly.', true)
          }
          if (!hit?.exists) throw new NotSent(`+${to} isn’t on WhatsApp.`, false)
          jid = hit.jid
          conn.known.add(to)
        }
        if (!byOwner) {
          // As a person would: seen typing for a moment first.
          await sock.sendPresenceUpdate('composing', jid).catch(() => undefined)
          await sleep(Math.min(5_000, 800 + text.length * 15))
          await sock.sendPresenceUpdate('paused', jid).catch(() => undefined)
        }
        if (!conn.open) throw new NotSent('WhatsApp is reconnecting. NEXORA will try again shortly.', true)
        const sent = await sock.sendMessage(jid, { text })
        if (!sent?.key.id) throw new Error('WhatsApp gave no message id.')
        return { providerMessageId: sent.key.id }
      }
    }
  }
}
