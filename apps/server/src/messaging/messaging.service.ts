import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation, type ChannelKind, type MessageAuthor, type Prisma } from '@nexora/db'
import { integrationDef, type IntegrationKind } from '@nexora/shared'
import type { Logger } from 'pino'
import { LOGGER, PrismaService } from '../core/providers'
import { ProviderError } from '../integrations/provider-http'
import { normalizePhone } from '../integrations/shopify/shopify.mapper'
import { SettingsService } from '../settings/settings.service'

export interface ChannelRow {
  id: string
  businessId: string
  kind: ChannelKind
  externalId: string | null
  phone: string | null
  dailyLimit: number
}

/** Thrown by a provider when the message certainly did not leave NEXORA (e.g. the socket is down). */
export class NotSent extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message)
  }
}

/**
 * How sure NEXORA is about a failed send. A provider's refusal (an answer saying no) or NotSent
 * means nothing was sent; a timeout or a dropped connection may have sent it.
 */
export function sendFailure(e: unknown, fallback: string): { reason: string; retryable: boolean; inDoubt: boolean } {
  if (e instanceof NotSent) return { reason: e.message, retryable: e.retryable, inDoubt: false }
  if (e instanceof ProviderError && e.kind !== 'network' && e.kind !== 'unavailable') return { reason: e.userMessage, retryable: e.kind === 'rate_limited', inDoubt: false }
  return { reason: e instanceof ProviderError ? e.userMessage : fallback, retryable: false, inDoubt: true }
}

/**
 * A way to send messages (linked phone, WhatsApp Cloud API, Messenger, Instagram). Each registers
 * itself at startup; without one NEXORA reports "not connected" and sends nothing.
 */
export interface MessageProvider {
  kind: ChannelKind
  /** Sends one text message. Throw NotSent when sure it wasn't sent; see sendFailure(). */
  send(input: { channel: ChannelRow; to: string; text: string; buttons?: string[]; /** Written by a person: sent without a typing pause. */ byOwner?: boolean }): Promise<{ providerMessageId: string }>
}

export type SendResult =
  | { status: 'sent'; via: ChannelKind; messageId: string }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string; retryable: boolean; inDoubt: boolean }

/** Automatic messages one customer can get in 24 hours, from all automations together. */
export const CUSTOMER_DAILY_CAP = 5
/** Messenger, Instagram and WhatsApp only allow free-form replies this long after the customer wrote. */
export const REPLY_WINDOW_MS = 24 * 3_600_000

const WHATSAPP: ChannelKind[] = ['wa_baileys', 'wa_cloud']
const name = (k: ChannelKind) => integrationDef(k as IntegrationKind).name

/**
 * Every automatic message goes through here (ARCHITECTURE §4.3): choose the connection, apply the
 * platform and NEXORA rules, write the message BEFORE sending so a retried job never sends twice,
 * then send. Nothing is ever reported as sent unless the provider accepted it.
 */
@Injectable()
export class MessagingService {
  private readonly providers = new Map<ChannelKind, MessageProvider>()

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  register(p: MessageProvider): void {
    this.providers.set(p.kind, p)
  }

  unregister(kind: ChannelKind): void {
    this.providers.delete(kind)
  }

  /** A connection NEXORA can send with now, or why not. `channelId`: only that number or account (conversations stay on theirs). */
  async usable(businessId: string, kind: ChannelKind, channelId?: string): Promise<ChannelRow | string> {
    const integration = await this.db.integration.findUnique({ where: { businessId_kind: { businessId, kind } }, select: { status: true, enabled: true } })
    if (!integration || integration.status !== 'connected' || !integration.enabled || !this.providers.has(kind)) return `${name(kind)} isn’t connected yet, so nothing was sent.`
    const channel = await this.db.channel.findFirst({ where: { businessId, kind, status: 'connected', ...(channelId ? { id: channelId } : {}) }, orderBy: { createdAt: 'asc' } })
    if (!channel) return `${name(kind)} has no connected number or account, so nothing was sent.`
    return channel
  }

  /** The WhatsApp connections to try, in order: the automation's choice, else the default, then the fallback if allowed. */
  async whatsAppRoute(businessId: string, preference: 'default' | 'wa_baileys' | 'wa_cloud' = 'default'): Promise<{ order: ChannelKind[]; fallback: boolean }> {
    const routing = await this.settings.get(businessId, 'whatsapp.routing')
    const first: ChannelKind = preference !== 'default' ? preference : (routing.defaultProvider ?? 'wa_baileys')
    const other = WHATSAPP.find((k) => k !== first)!
    // With no default chosen, either connection may be used; otherwise the second only as a fallback.
    const fallback = preference === 'default' && (routing.defaultProvider === null || routing.fallbackEnabled)
    return { order: fallback ? [first, other] : [first], fallback }
  }

  /** Why a WhatsApp message couldn't be sent right now, or null when it could. Sends nothing. */
  async whatsAppReadiness(businessId: string, preference: 'default' | 'wa_baileys' | 'wa_cloud' = 'default'): Promise<string | null> {
    let reason = ''
    for (const kind of (await this.whatsAppRoute(businessId, preference)).order) {
      const c = await this.usable(businessId, kind)
      if (typeof c !== 'string') return null
      reason ||= c.replace(', so nothing was sent', '')
    }
    return reason
  }

  /**
   * Sends a WhatsApp message to the customer of an order. Rules: one message per `idempotencyKey`
   * ever; at most CUSTOMER_DAILY_CAP automatic messages per customer per day; the channel's daily
   * limit; the Cloud API's 24-hour rule (outside it only approved templates may start a chat).
   */
  async sendToCustomer(input: {
    businessId: string
    phone: string | null
    name: string
    text: string
    buttons?: string[]
    idempotencyKey: string
    provider?: 'default' | 'wa_baileys' | 'wa_cloud'
    customerId?: string | null
    orderId?: string | null
  }): Promise<SendResult> {
    const to = normalizePhone(input.phone)?.replace(/^\+/, '')
    if (!to) return { status: 'skipped', reason: 'The customer has no usable phone number.' }

    const existing = await this.db.message.findUnique({ where: { businessId_idempotencyKey: { businessId: input.businessId, idempotencyKey: input.idempotencyKey } } })
    if (existing && existing.status !== 'failed') {
      return existing.status === 'queued'
        ? { status: 'failed', reason: 'An earlier attempt to send this message was interrupted; NEXORA won’t risk sending it twice.', retryable: false, inDoubt: true }
        : { status: 'skipped', reason: 'This message was already sent.' }
    }

    const route = await this.whatsAppRoute(input.businessId, input.provider)
    let channel: ChannelRow | null = null
    let reason = ''
    for (const kind of route.order) {
      const c = await this.usable(input.businessId, kind)
      if (typeof c !== 'string') {
        channel = c
        break
      }
      reason ||= c
    }
    if (!channel) return { status: 'skipped', reason }

    const identity = await this.db.contactIdentity.findUnique({ where: { businessId_channelKind_externalId: { businessId: input.businessId, channelKind: channel.kind, externalId: to } } })
    const since = new Date(Date.now() - REPLY_WINDOW_MS)
    if (identity) {
      const recent = await this.db.message.count({ where: { businessId: input.businessId, direction: 'out', author: 'system', status: { not: 'failed' }, createdAt: { gte: since }, conversation: { contactId: identity.contactId } } })
      if (recent >= CUSTOMER_DAILY_CAP) return { status: 'skipped', reason: `This customer already got ${CUSTOMER_DAILY_CAP} automatic messages in the last 24 hours.` }
    }
    const sentToday = await this.db.message.count({ where: { businessId: input.businessId, direction: 'out', status: { not: 'failed' }, createdAt: { gte: since }, conversation: { channelId: channel.id } } })
    if (sentToday >= channel.dailyLimit) return { status: 'skipped', reason: `${name(channel.kind)} reached its limit of ${channel.dailyLimit} messages a day.` }

    const conversation = await this.conversationFor(input.businessId, channel, to, input.name, input.customerId ?? null, input.orderId ?? null, identity?.contactId)
    if (channel.kind === 'wa_cloud' && !(conversation.lastInboundAt && conversation.lastInboundAt >= since)) {
      return { status: 'skipped', reason: 'The WhatsApp Cloud API only lets businesses start a chat with an approved template, and none is set up for this message.' }
    }
    return this.deliver(input.businessId, channel, conversation.id, to, input.text, input.buttons, input.idempotencyKey, existing?.id)
  }

  /**
   * Replies in an existing conversation, on its own channel, within the platform's reply window.
   * Automatic replies stop as soon as a person handles the conversation; `handover` is the one
   * message that tells the customer so.
   */
  async reply(input: { businessId: string; conversationId: string; text: string; idempotencyKey: string; author?: MessageAuthor; sources?: string[]; buttons?: string[]; handover?: boolean }): Promise<SendResult> {
    const conv = await this.db.conversation.findFirst({ where: { id: input.conversationId, businessId: input.businessId }, include: { channel: true, contact: { include: { identities: true } } } })
    if (!conv) return { status: 'skipped', reason: 'The conversation no longer exists.' }
    const existing = await this.db.message.findUnique({ where: { businessId_idempotencyKey: { businessId: input.businessId, idempotencyKey: input.idempotencyKey } } })
    if (existing && existing.status !== 'failed') return existing.status === 'queued' ? { status: 'failed', reason: 'An earlier attempt was interrupted; NEXORA won’t risk replying twice.', retryable: false, inDoubt: true } : { status: 'skipped', reason: 'This reply was already sent.' }
    if (!input.handover && input.author !== 'owner' && (conv.mode === 'human' || conv.needsHuman)) return { status: 'skipped', reason: 'You are handling this conversation yourself.' }
    const windowClosed = !conv.lastInboundAt || conv.lastInboundAt.getTime() < Date.now() - REPLY_WINDOW_MS
    // A person may write later on their own linked phone; every other case follows the platforms' 24-hour rule.
    if (windowClosed && !(input.author === 'owner' && conv.channel.kind === 'wa_baileys')) return { status: 'skipped', reason: `The customer wrote more than 24 hours ago, so the platform no longer allows ${input.author === 'owner' ? 'a reply' : 'an automatic reply'}.` }
    const channel = await this.usable(input.businessId, conv.channel.kind, conv.channelId)
    if (typeof channel === 'string') return { status: 'skipped', reason: channel }
    const addresses = conv.contact.identities.filter((i) => i.channelKind === conv.channel.kind).map((i) => i.externalId)
    const to = addresses.find((a) => /^\d+$/.test(a)) ?? addresses[0]
    if (!to) return { status: 'skipped', reason: 'NEXORA doesn’t know this customer’s address on this channel.' }
    return this.deliver(input.businessId, channel, conv.id, to, input.text, input.buttons, input.idempotencyKey, existing?.id, input.author, input.sources)
  }

  /** Alerts to the owner's own WhatsApp. Not stored as a customer conversation. */
  async sendToOwner(businessId: string, phone: string, text: string, provider: 'default' | 'wa_baileys' | 'wa_cloud'): Promise<SendResult> {
    const to = normalizePhone(phone)?.replace(/^\+/, '')
    if (!to) return { status: 'skipped', reason: 'Your alert phone number isn’t valid.' }
    const route = await this.whatsAppRoute(businessId, provider)
    let reason = ''
    for (const kind of route.order) {
      const c = await this.usable(businessId, kind)
      if (typeof c === 'string') {
        reason ||= c
        continue
      }
      if (c.kind === 'wa_cloud') {
        reason ||= 'The WhatsApp Cloud API needs an approved template for alerts, and none is set up.'
        continue
      }
      try {
        const res = await this.providers.get(c.kind)!.send({ channel: c, to, text })
        return { status: 'sent', via: c.kind, messageId: res.providerMessageId }
      } catch (e) {
        return { status: 'failed', ...sendFailure(e, 'WhatsApp didn’t accept the alert.') }
      }
    }
    return { status: 'skipped', reason }
  }

  private async conversationFor(businessId: string, channel: ChannelRow, to: string, contactName: string, customerId: string | null, orderId: string | null, contactId?: string) {
    if (!contactId) {
      try {
        const contact = await this.db.contact.create({ data: { businessId, name: contactName.slice(0, 191) || 'Customer', customerId, identities: { create: { businessId, channelKind: channel.kind, externalId: to } } } })
        contactId = contact.id
      } catch (e) {
        if (!isUniqueViolation(e)) throw e
        contactId = (await this.db.contactIdentity.findUniqueOrThrow({ where: { businessId_channelKind_externalId: { businessId, channelKind: channel.kind, externalId: to } } })).contactId
      }
    }
    const open = await this.db.conversation.findFirst({ where: { businessId, contactId, channelId: channel.id, status: 'open' }, orderBy: { createdAt: 'desc' } })
    if (open) {
      // The latest order is the one the customer will most likely answer about.
      if (orderId && open.orderId !== orderId) await this.db.conversation.update({ where: { id: open.id }, data: { orderId } })
      return open
    }
    return this.db.conversation.create({ data: { businessId, contactId, channelId: channel.id, orderId } })
  }

  /** Writes the message as "queued" first (unique per idempotency key), then sends and records the outcome. */
  private async deliver(businessId: string, channel: ChannelRow, conversationId: string, to: string, text: string, buttons: string[] | undefined, idempotencyKey: string, failedId?: string, author: MessageAuthor = 'system', sources?: string[]): Promise<SendResult> {
    let id: string
    const content: Prisma.InputJsonValue | undefined = buttons?.length || sources?.length ? { ...(buttons?.length ? { buttons } : {}), ...(sources?.length ? { sources } : {}) } : undefined
    if (failedId) {
      const claimed = await this.db.message.updateMany({ where: { id: failedId, status: 'failed' }, data: { status: 'queued', text, conversationId, error: null } })
      if (claimed.count !== 1) return { status: 'failed', reason: 'Another attempt is sending this message.', retryable: false, inDoubt: true }
      id = failedId
    } else {
      try {
        id = (await this.db.message.create({ data: { businessId, conversationId, direction: 'out', author, status: 'queued', text, content, idempotencyKey } })).id
      } catch (e) {
        if (isUniqueViolation(e)) return { status: 'skipped', reason: 'This message was already sent.' }
        throw e
      }
    }
    try {
      const res = await this.providers.get(channel.kind)!.send({ channel, to, text, buttons, byOwner: author === 'owner' })
      await this.recordSent(businessId, id, res.providerMessageId)
      await this.db.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } })
      return { status: 'sent', via: channel.kind, messageId: id }
    } catch (e) {
      const f = sendFailure(e, `${name(channel.kind)} didn’t confirm the message.`)
      // Only a failure that surely didn't send frees the key for another attempt; otherwise the
      // message stays "queued" and is never sent again automatically.
      await this.db.message.update({ where: { id }, data: { status: f.inDoubt ? 'queued' : 'failed', error: f.reason.slice(0, 300) } })
      this.log.warn({ businessId, kind: channel.kind, err: e instanceof ProviderError ? e.detail : String(e) }, 'message send failed')
      return { status: 'failed', ...f }
    }
  }

  /**
   * Stores the provider's id. An echo of this very message (the platform reports messages sent from
   * the account) may have been stored first; it is replaced by the original.
   */
  private async recordSent(businessId: string, id: string, providerMessageId: string): Promise<void> {
    const data = { status: 'sent' as const, providerMessageId: providerMessageId.slice(0, 191), error: null }
    try {
      await this.db.message.update({ where: { id }, data })
    } catch (e) {
      if (!isUniqueViolation(e)) throw e
      await this.db.message.deleteMany({ where: { businessId, providerMessageId: data.providerMessageId, id: { not: id } } })
      await this.db.message.update({ where: { id }, data })
    }
  }
}
