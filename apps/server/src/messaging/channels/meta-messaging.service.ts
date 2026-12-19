import { Inject, Injectable, type OnModuleInit } from '@nestjs/common'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Prisma } from '@nexora/db'
import type { Config } from '../../config/env'
import { CONFIG, PrismaService } from '../../core/providers'
import { EventsService } from '../../events/events.service'
import { CredentialsService } from '../../integrations/credentials.service'
import { IntegrationLogService } from '../../integrations/integration-log.service'
import { MetaClient, MetaError, META_API_VERSION } from '../../integrations/meta/meta.client'
import { ProviderError, type FetchLike } from '../../integrations/provider-http'
import { InboxService, type IncomingMessage } from '../inbox.service'
import { MessagingService, type ChannelRow, type MessageProvider } from '../messaging.service'

export const META_CHANNELS = ['wa_cloud', 'messenger', 'instagram'] as const
export type MetaChannelKind = (typeof META_CHANNELS)[number]
export const isMetaChannel = (k: string): k is MetaChannelKind => (META_CHANNELS as readonly string[]).includes(k)

export interface MetaChannelMeta {
  /** Proves to Meta that the webhook address belongs to this business. Not a secret that gives access to anything. */
  verifyToken?: string
  scopes?: string[]
  notes?: { tone: 'info' | 'warning'; text: string }[]
}

const NAMES = { wa_cloud: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' } as const
const TOKEN = { wa_cloud: 'accessToken', messenger: 'pageAccessToken', instagram: 'accessToken' } as const
const ACCOUNT = { wa_cloud: 'phoneNumberId', messenger: 'pageId', instagram: 'instagramAccountId' } as const
/** Longest single message. Instagram counts bytes, the others characters; longer texts are sent in parts. */
const LIMIT = { wa_cloud: { max: 4000, bytes: false }, messenger: { max: 1900, bytes: false }, instagram: { max: 950, bytes: true } } as const

type Json = Record<string, any>

/**
 * WhatsApp Business Platform, Messenger and Instagram Direct: one Graph API, one webhook address.
 * Checks the owner's keys, subscribes to messages, turns webhook events into inbox messages, and
 * sends replies. Platform rules (24-hour window) are applied before anything reaches this class.
 */
@Injectable()
export class MetaMessagingService implements OnModuleInit {
  /** Replaced by tests. */
  fetchImpl: FetchLike | undefined

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CredentialsService) private readonly credentials: CredentialsService,
    @Inject(IntegrationLogService) private readonly logs: IntegrationLogService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(InboxService) private readonly inbox: InboxService
  ) {}

  onModuleInit(): void {
    for (const kind of META_CHANNELS) this.messaging.register(this.provider(kind))
  }

  private async client(businessId: string, kind: MetaChannelKind): Promise<MetaClient> {
    const c = await this.credentials.reveal(businessId, kind)
    const token = c[TOKEN[kind]] ?? ''
    // Tokens from Instagram login work on Instagram's own host, without app secret proof.
    const instagramLogin = kind === 'instagram' && token.startsWith('IG')
    return new MetaClient(token, instagramLogin ? undefined : c.appSecret, {
      ...(this.fetchImpl ? { fetch: (url: string, init: RequestInit) => this.fetchImpl!(url, init) } : {}),
      log: this.logs.recorder(businessId, kind),
      ...(instagramLogin ? { base: `https://graph.instagram.com/${META_API_VERSION}` } : {})
    })
  }

  webhookUrl(): string | null {
    return this.config.webhookBase ? `${this.config.webhookBase}/api/v1/webhooks/meta` : null
  }

  /* ---------------------------------------------------------------- checking ---- */

  async check(businessId: string, kind: MetaChannelKind): Promise<{ ok: boolean; message: string }> {
    const row = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } } })
    if (!row) return { ok: false, message: `Connect ${NAMES[kind]} first.` }
    const settings = (row.settings ?? {}) as Record<string, string>
    const before = (row.meta ?? {}) as MetaChannelMeta
    const meta: MetaChannelMeta = { verifyToken: before.verifyToken ?? randomBytes(24).toString('hex'), notes: [] }
    try {
      const client = await this.client(businessId, kind)
      const account = settings[ACCOUNT[kind]] ?? ''
      const found = kind === 'wa_cloud' ? await this.checkWhatsApp(client, account, settings.businessAccountId ?? '', meta) : kind === 'messenger' ? await this.checkPage(client, account, meta) : await this.checkInstagram(client, account, meta)
      if (found.phone && (await this.db.channel.findFirst({ where: { businessId, kind: 'wa_baileys', phone: found.phone, status: { not: 'removed' } }, select: { id: true } })))
        throw new ProviderError('invalid', `+${found.phone} is already connected with a QR code. A number can only use one of the two WhatsApp connections.`)
      if (!this.webhookUrl()) meta.notes!.push({ tone: 'warning', text: 'NEXORA has no public web address yet, so Meta can’t deliver messages here. You can send, but customer messages won’t arrive until NEXORA runs on a server with a domain.' })
      await this.db.$transaction(async (tx) => {
        // One account per connection: a replaced number keeps its old conversations, but is no longer used.
        await tx.channel.updateMany({ where: { businessId, kind, externalId: { not: account }, status: { not: 'removed' } }, data: { status: 'disconnected' } })
        const channel = await tx.channel.findFirst({ where: { businessId, kind, externalId: account } })
        const data = { label: found.label.slice(0, 60), phone: found.phone, status: 'connected', lastError: null }
        if (channel) await tx.channel.update({ where: { id: channel.id }, data })
        else await tx.channel.create({ data: { businessId, kind, externalId: account, dailyLimit: 1000, ...data } })
        await tx.integration.update({ where: { id: row.id }, data: { status: 'connected', account: found.label.slice(0, 191), lastError: null, checkedAt: new Date(), lastSyncAt: new Date(), meta: meta as Prisma.InputJsonValue } })
      })
      return { ok: true, message: `Connected to ${found.label}.${this.webhookUrl() ? ' Add the address and verify token shown here in your Meta app so messages arrive.' : ''}` }
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e
      // A temporary problem doesn't undo an earlier successful check.
      const keep = e.retryable && row.checkedAt
      await this.db.integration.update({ where: { id: row.id }, data: { status: keep ? row.status : 'error', lastError: e.userMessage, meta: { ...before, verifyToken: meta.verifyToken } as Prisma.InputJsonValue } })
      if (!keep) await this.db.channel.updateMany({ where: { businessId, kind, status: 'connected' }, data: { status: 'error', lastError: e.userMessage.slice(0, 300) } })
      return { ok: false, message: e.userMessage }
    } finally {
      await this.events.publish(businessId, 'integration.changed', ['integrations.list', 'automations.list', 'inbox.list'])
    }
  }

  private async checkWhatsApp(client: MetaClient, phoneNumberId: string, accountId: string, meta: MetaChannelMeta): Promise<{ label: string; phone: string | null }> {
    const p = await client.get<{ display_phone_number?: string; verified_name?: string }>('wa.check', phoneNumberId, { fields: 'display_phone_number,verified_name' })
    const granted = await client.get<{ data?: { permission: string; status: string }[] }>('wa.check.permissions', 'me/permissions').catch(() => null)
    if (granted?.data) {
      meta.scopes = granted.data.filter((x) => x.status === 'granted').map((x) => x.permission)
      if (!meta.scopes.includes('whatsapp_business_messaging')) throw new ProviderError('permission', 'This token can’t send WhatsApp messages. Create one with the whatsapp_business_messaging permission.')
    }
    await this.subscribe(meta, () => client.post('wa.subscribe', `${accountId}/subscribed_apps`, {}), 'WhatsApp')
    const phone = p.display_phone_number?.replace(/\D/g, '') || null
    return { label: [p.display_phone_number, p.verified_name].filter(Boolean).join(' · ') || `Number ${phoneNumberId}`, phone }
  }

  private async checkPage(client: MetaClient, pageId: string, meta: MetaChannelMeta): Promise<{ label: string; phone: null }> {
    const page = await client.get<{ id: string; name?: string }>('messenger.check', 'me', { fields: 'id,name' })
    if (page.id !== pageId) throw new ProviderError('invalid', `This token belongs to ${page.name ? `“${page.name}”` : 'another account'}, not to the Page ID you entered. Use that Page’s own access token.`)
    await this.subscribe(meta, () => client.post('messenger.subscribe', `${pageId}/subscribed_apps`, { subscribed_fields: 'messages,message_echoes,message_deliveries,message_reads,messaging_postbacks' }), 'Messenger')
    return { label: page.name ?? `Page ${pageId}`, phone: null }
  }

  private async checkInstagram(client: MetaClient, accountId: string, meta: MetaChannelMeta): Promise<{ label: string; phone: null }> {
    if (client.onInstagram) {
      const me = await client.get<{ id?: string; user_id?: string; username?: string }>('instagram.check', 'me', { fields: 'id,user_id,username' })
      if (me.user_id !== accountId && me.id !== accountId) throw new ProviderError('invalid', `This token belongs to @${me.username ?? 'another account'}, whose account ID is ${me.user_id ?? 'different'}. Check the ID.`)
      await this.subscribe(meta, () => client.post('instagram.subscribe', 'me/subscribed_apps', { subscribed_fields: 'messages' }), 'Instagram')
      return { label: me.username ? `@${me.username}` : `Account ${accountId}`, phone: null }
    }
    const a = await client.get<{ username?: string }>('instagram.check', accountId, { fields: 'username' })
    return { label: a.username ? `@${a.username}` : `Account ${accountId}`, phone: null }
  }

  /** Asks Meta to deliver this account's messages to the app. Without it sending still works, so it is a note, not a failure. */
  private async subscribe(meta: MetaChannelMeta, fn: () => Promise<unknown>, name: string): Promise<void> {
    try {
      await fn()
    } catch (e) {
      const why = e instanceof ProviderError ? e.userMessage : 'Meta didn’t answer.'
      meta.notes!.push({ tone: 'warning', text: `NEXORA couldn’t switch on incoming ${name} messages for this account: ${why}` })
    }
  }

  /** The owner disconnected: nothing is sent from or received for this account any more. */
  async disconnected(businessId: string, kind: MetaChannelKind, tx: Prisma.TransactionClient): Promise<void> {
    await tx.channel.updateMany({ where: { businessId, kind }, data: { status: 'disconnected' } })
  }

  /* ----------------------------------------------------------------- sending ---- */

  private provider(kind: MetaChannelKind): MessageProvider {
    return {
      kind,
      send: async ({ channel, to, text, buttons }) => {
        const client = await this.client(channel.businessId, kind)
        const parts = splitText(text, LIMIT[kind])
        let id = ''
        for (const [i, part] of parts.entries()) {
          const last = i === parts.length - 1
          try {
            id = (await this.sendPart(client, kind, channel, to, part, last ? buttons : undefined)) || id
          } catch (e) {
            // Something already arrived: not repeated, and the owner sees it needs a look.
            if (i > 0) throw new Error(`Only ${i} of ${parts.length} parts were sent.`, { cause: e })
            throw friendlier(e)
          }
        }
        if (!id) throw new Error('Meta sent no message id.')
        return { providerMessageId: id }
      }
    }
  }

  private async sendPart(client: MetaClient, kind: MetaChannelKind, channel: ChannelRow, to: string, text: string, buttons?: string[]): Promise<string> {
    if (kind === 'wa_cloud') {
      const address = /^\d+$/.test(to) ? { to } : { recipient: to }
      const body =
        buttons?.length && text.length <= 1024
          ? { type: 'interactive', interactive: { type: 'button', body: { text }, action: { buttons: buttons.slice(0, 3).map((b, i) => ({ type: 'reply', reply: { id: `b${i + 1}`, title: b.slice(0, 20) } })) } } }
          : { type: 'text', text: { body: text, preview_url: true } }
      const r = await client.postJson<{ messages?: { id: string }[] }>('wa.send', `${channel.externalId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', ...address, ...body })
      return r.messages?.[0]?.id ?? ''
    }
    const message = { text, ...(buttons?.length ? { quick_replies: buttons.map((b) => ({ content_type: 'text', title: b.slice(0, 20), payload: b })) } : {}) }
    const r = await client.postJson<{ message_id?: string }>(`${kind}.send`, `${channel.externalId}/messages`, { recipient: { id: to }, ...(kind === 'messenger' ? { messaging_type: 'RESPONSE' } : {}), message })
    return r.message_id ?? ''
  }

  /* ---------------------------------------------------------------- webhooks ---- */

  /** Meta's address check: the token must be one NEXORA made for a connection of this kind. */
  async ownsVerifyToken(token: string): Promise<boolean> {
    if (token.length < 16 || token.length > 200) return false
    const rows = await this.db.integration.findMany({ where: { kind: { in: [...META_CHANNELS] }, status: { not: 'disconnected' } }, select: { meta: true } })
    const given = Buffer.from(token)
    return rows.some((r) => {
      const mine = Buffer.from((r.meta as MetaChannelMeta | null)?.verifyToken ?? '')
      return mine.length === given.length && timingSafeEqual(mine, given)
    })
  }

  /** Which connection each part of a delivery is for, with the app secret its signature must match. */
  async targets(body: Json): Promise<{ businessId: string; kind: MetaChannelKind; entry: Json; secret: string }[]> {
    const kind: MetaChannelKind | null = body.object === 'whatsapp_business_account' ? 'wa_cloud' : body.object === 'page' ? 'messenger' : body.object === 'instagram' ? 'instagram' : null
    if (!kind || !Array.isArray(body.entry)) return []
    const out = []
    for (const entry of (body.entry as Json[]).slice(0, 50)) {
      const ids = kind === 'wa_cloud' ? [...new Set(((entry.changes ?? []) as Json[]).map((c) => String(c.value?.metadata?.phone_number_id ?? '')).filter(Boolean))] : [String(entry.id ?? '')].filter(Boolean)
      const channels = ids.length ? await this.db.channel.findMany({ where: { kind, externalId: { in: ids }, status: { notIn: ['disconnected', 'removed'] } }, select: { businessId: true } }) : []
      for (const businessId of new Set(channels.map((c) => c.businessId))) out.push({ businessId, kind, entry, secret: (await this.credentials.reveal(businessId, kind)).appSecret ?? '' })
    }
    return out
  }

  async applyWebhook(businessId: string, kind: MetaChannelKind, entry: Json): Promise<'processed' | 'ignored'> {
    const active = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } }, select: { status: true, enabled: true } })
    if (!active?.enabled || active.status === 'disconnected') return 'ignored'
    let n = 0
    if (kind === 'wa_cloud') for (const change of (entry.changes ?? []) as Json[]) n += change.field === 'messages' ? await this.whatsapp(businessId, change.value ?? {}) : 0
    else for (const ev of (entry.messaging ?? []) as Json[]) n += await this.messagingEvent(businessId, kind, String(entry.id), ev)
    return n ? 'processed' : 'ignored'
  }

  private async whatsapp(businessId: string, value: Json): Promise<number> {
    const channel = await this.db.channel.findFirst({ where: { businessId, kind: 'wa_cloud', externalId: String(value.metadata?.phone_number_id ?? '') } })
    if (!channel) return 0
    let n = 0
    for (const m of (value.messages ?? []) as Json[]) {
      const content = whatsAppContent(m)
      if (!content || !m.id) continue
      const contact = ((value.contacts ?? []) as Json[]).find((c) => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id))
      await this.inbox.receive({
        businessId,
        channelId: channel.id,
        kind: 'wa_cloud',
        // Customers with a username may hide their number; then only the user id is known.
        addresses: [m.from, m.from_user_id].filter(Boolean).map(String),
        name: String(contact?.profile?.name ?? ''),
        ...content,
        providerMessageId: String(m.id),
        at: new Date(Number(m.timestamp) * 1000 || Date.now()),
        fromBusiness: false
      })
      n++
    }
    for (const s of (value.statuses ?? []) as Json[]) {
      if (!['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue
      const err = s.errors?.[0]
      await this.inbox.updateStatus(businessId, String(s.id), s.status, err ? deliveryError(Number(err.code), String(err.title ?? err.message ?? '')) : undefined)
      n++
    }
    return n
  }

  private async messagingEvent(businessId: string, kind: 'messenger' | 'instagram', account: string, ev: Json): Promise<number> {
    const channel = await this.db.channel.findFirst({ where: { businessId, kind, externalId: account } })
    if (!channel) return 0
    const at = new Date(Number(ev.timestamp) || Date.now())
    if (ev.delivery?.mids) {
      for (const mid of ev.delivery.mids as string[]) await this.inbox.updateStatus(businessId, mid, 'delivered')
      return 1
    }
    if (ev.read) {
      if (ev.read.mid) await this.inbox.updateStatus(businessId, String(ev.read.mid), 'read')
      else if (ev.read.watermark && ev.sender?.id) await this.inbox.readUpTo(businessId, channel.id, String(ev.sender.id), new Date(Number(ev.read.watermark)))
      return 1
    }
    const m = (ev.message ?? (ev.postback ? { mid: ev.postback.mid, text: ev.postback.title } : null)) as Json | null
    if (!m?.mid || m.is_deleted || m.is_unsupported) return 0
    const echo = m.is_echo === true
    const customer = String((echo ? ev.recipient?.id : ev.sender?.id) ?? '')
    if (!customer || customer === account) return 0
    const attachment = attachmentName(String(m.attachments?.[0]?.type ?? ''), !!m.attachments?.length)
    if (!m.text && !attachment) return 0
    const incoming: IncomingMessage = { businessId, channelId: channel.id, kind, addresses: [customer], name: '', text: m.text ? String(m.text) : null, attachment, providerMessageId: String(m.mid), at, fromBusiness: echo }
    if (!echo && !(await this.db.contactIdentity.findUnique({ where: { businessId_channelKind_externalId: { businessId, channelKind: kind, externalId: customer } }, select: { id: true } }))) incoming.name = await this.nameOf(businessId, kind, customer)
    await this.inbox.receive(incoming)
    return 1
  }

  /** The customer's public name, when Meta shares it. Their message is stored either way. */
  private async nameOf(businessId: string, kind: 'messenger' | 'instagram', id: string): Promise<string> {
    try {
      const u = await (await this.client(businessId, kind)).get<{ name?: string; username?: string; first_name?: string; last_name?: string }>(`${kind}.profile`, id, { fields: kind === 'messenger' ? 'first_name,last_name' : 'name,username' })
      return u.name || [u.first_name, u.last_name].filter(Boolean).join(' ') || (u.username ? `@${u.username}` : '')
    } catch {
      return ''
    }
  }
}

function whatsAppContent(m: Json): { text: string | null; attachment: string | null } | null {
  const type = String(m.type ?? '')
  if (type === 'text') return { text: String(m.text?.body ?? ''), attachment: null }
  if (type === 'button') return { text: String(m.button?.text ?? ''), attachment: null }
  if (type === 'interactive') return { text: String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? ''), attachment: null }
  if (type === 'reaction' || type === 'system' || type === 'ephemeral') return null
  return { text: m[type]?.caption ? String(m[type].caption) : null, attachment: attachmentName(type, true) }
}

const ATTACHMENTS: Record<string, string> = { image: 'photo', video: 'video', audio: 'voice message', voice: 'voice message', file: 'file', document: 'file', sticker: 'sticker', location: 'location', contacts: 'contact card', story_mention: 'story mention', share: 'shared post', ig_reel: 'shared post', reel: 'shared post' }
export function attachmentName(type: string, present: boolean): string | null {
  return present ? (ATTACHMENTS[type] ?? 'message type NEXORA can’t show') : null
}

/** Splits at paragraph, sentence or word ends so each part stays within the platform's limit. */
export function splitText(text: string, limit: { max: number; bytes: boolean }): string[] {
  const size = (s: string) => (limit.bytes ? Buffer.byteLength(s) : s.length)
  const parts: string[] = []
  let rest = text.trim()
  while (size(rest) > limit.max) {
    let end = rest.length
    while (size(rest.slice(0, end)) > limit.max) end = Math.min(end - 1, Math.floor((end * limit.max) / size(rest.slice(0, end))))
    const head = rest.slice(0, end)
    const cut = Math.max(...['\n\n', '\n', '. ', '? ', '! ', '۔ ', '؟ '].map((s) => head.lastIndexOf(s) + s.length - 1), 0)
    const at = cut > end / 2 ? cut : head.lastIndexOf(' ') > end / 2 ? head.lastIndexOf(' ') : end - (/[\uD800-\uDBFF]$/.test(head) ? 1 : 0)
    parts.push(rest.slice(0, at).trim())
    rest = rest.slice(at).trim()
  }
  if (rest) parts.push(rest)
  return parts
}

function deliveryError(code: number, title: string): string {
  if (code === 131047) return 'The customer wrote more than 24 hours ago, so WhatsApp only allows approved templates.'
  if (code === 131026) return 'WhatsApp couldn’t deliver it: the number may not use WhatsApp or has an old version.'
  if (code === 131049 || code === 131050) return 'WhatsApp didn’t deliver it to protect the customer from too many business messages.'
  return title ? `WhatsApp couldn’t deliver it: ${title}` : 'WhatsApp couldn’t deliver this message.'
}

/** Plain words for the refusals these channels give most. */
function friendlier(e: unknown): unknown {
  if (!(e instanceof MetaError)) return e
  const say = (text: string, kind = e.kind) => new MetaError(kind, text, e.httpStatus, e.detail, e.code, e.subcode)
  if (e.code === 131047 || e.subcode === 2018278 || e.subcode === 2534022) return say('The customer wrote more than 24 hours ago, so the platform no longer allows this reply.', 'invalid')
  if (e.code === 131026 || e.code === 131030) return say(e.code === 131030 ? 'This is a WhatsApp test number: add the customer’s number to its allowed list in your Meta app first.' : 'WhatsApp can’t deliver to this number.', 'invalid')
  if (e.code === 130429 || e.code === 131056 || e.code === 80007) return say('WhatsApp is limiting how fast messages can be sent. NEXORA will try again shortly.', 'rate_limited')
  if (e.code === 551) return say('This person can’t receive messages right now.', 'invalid')
  return e
}

