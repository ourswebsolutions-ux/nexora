import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation, Prisma, type ChannelKind, type MessageAuthor, type MessageStatus } from '@nexora/db'
import type { Conversation, ConversationMode, EndpointId, InboxQuery, Message, SupportSettings } from '@nexora/shared'
import type { Logger } from 'pino'
import { AutomationEventsService } from '../automations/automation-events.service'
import { conflict, notFound } from '../core/errors'
import { LOGGER, PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { NotificationsService } from '../notifications/notifications.service'
import { SettingsService } from '../settings/settings.service'
import { MessagingService, REPLY_WINDOW_MS } from './messaging.service'
import { samePhone } from './phone'

export const INBOX_DEPENDENTS: EndpointId[] = ['inbox.list', 'inbox.counts', 'inbox.messages', 'dashboard.summary']

/** A message as a channel delivered it, already checked to be from the platform. */
export interface IncomingMessage {
  businessId: string
  channelId: string
  kind: ChannelKind
  /** The customer's addresses on this channel: phone digits first when known, then platform ids. */
  addresses: string[]
  name: string
  /** Null for a photo, voice message or anything else without text. */
  text: string | null
  /** "photo", "voice message"… for messages that are more than text. */
  attachment: string | null
  providerMessageId: string
  at: Date
  /** The business wrote it outside NEXORA (on the phone or in Meta's own inbox). */
  fromBusiness: boolean
}

export type Received = { status: 'stored'; conversationId: string; messageId: string } | { status: 'duplicate' | 'ours' | 'ignored' }

export interface Draft {
  text: string
  sources: string[]
  messageId: string
  at: string
}

/** Messages older than this are kept but not answered automatically (the phone was offline for a while). */
const ANSWER_WITHIN_MS = 6 * 3_600_000
const WHATSAPP: ChannelKind[] = ['wa_baileys', 'wa_cloud']
const PLATFORM = { wa_baileys: 'WhatsApp', wa_cloud: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' } as const
const ORDER: Record<MessageStatus, number> = { failed: 0, queued: 0, sent: 1, delivered: 2, read: 3, received: 3 }

const withDetails = {
  contact: { include: { identities: true, customer: { select: { name: true, _count: { select: { orders: true } } } } } },
  channel: true,
  messages: { orderBy: { createdAt: 'desc' }, take: 1 }
} satisfies Prisma.ConversationInclude
type Row = Prisma.ConversationGetPayload<{ include: typeof withDetails }>

/** What the AI does in a conversation, from the general setting unless the owner chose otherwise there. */
export function modeFor(settings: SupportSettings, kind: ChannelKind): ConversationMode {
  const channel = settings.channels[kind].mode
  if (!settings.enabled || channel === 'off') return 'human'
  return channel === 'default' ? settings.defaultMode : channel
}

/**
 * Every conversation with customers, on every channel: storing what arrives (once), who it is,
 * who answers (the AI or a person), and the owner's inbox.
 */
@Injectable()
export class InboxService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(AutomationEventsService) private readonly automations: AutomationEventsService,
    @Inject(EventsService) private readonly events: EventsService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  /* -------------------------------------------------------------- receiving ---- */

  /**
   * Stores one message and starts whatever reacts to it. The platform's message id is unique, so a
   * repeated delivery does nothing. Never sends anything itself.
   */
  async receive(m: IncomingMessage): Promise<Received> {
    const addresses = m.addresses.filter(Boolean).map((a) => a.slice(0, 191))
    if (!addresses.length || !m.providerMessageId) return { status: 'ignored' }
    const providerMessageId = m.providerMessageId.slice(0, 191)
    if (await this.db.message.findUnique({ where: { businessId_providerMessageId: { businessId: m.businessId, providerMessageId } }, select: { id: true } })) return { status: m.fromBusiness ? 'ours' : 'duplicate' }
    const contactId = await this.contactFor(m, addresses)
    if (!m.fromBusiness) await this.recognise(m.businessId, contactId, m.kind, addresses)
    const settings = await this.settings.get(m.businessId, 'ai.support')
    const text = m.text?.trim().slice(0, 8000) || null
    const at = m.at.getTime() > Date.now() ? new Date() : m.at

    if (m.fromBusiness && (await this.isOurOwn(m, contactId, text))) return { status: 'ours' }
    const result = await this.db
      .$transaction(async (tx) => {
        const last = await tx.conversation.findFirst({ where: { businessId: m.businessId, contactId, channelId: m.channelId }, orderBy: { createdAt: 'desc' } })
        const conv = last ?? (await tx.conversation.create({ data: { businessId: m.businessId, contactId, channelId: m.channelId, mode: modeFor(settings, m.kind) } }))
        const first = !last || !(await tx.message.findFirst({ where: { conversationId: conv.id, direction: 'in' }, select: { id: true } }))
        const message = await tx.message.create({
          data: {
            businessId: m.businessId,
            conversationId: conv.id,
            direction: m.fromBusiness ? 'out' : 'in',
            author: m.fromBusiness ? 'owner' : 'customer',
            status: m.fromBusiness ? 'sent' : 'received',
            text,
            content: m.attachment ? { attachment: m.attachment } : undefined,
            providerMessageId,
            createdAt: at
          }
        })
        const reopened = conv.status === 'closed'
        // A reopened conversation starts fresh; otherwise the owner's choice for it stays.
        const follows = reopened || conv.modeSetBy === 'settings'
        await tx.conversation.update({
          where: { id: conv.id },
          data: m.fromBusiness
            ? // The owner answered on their phone or in Meta's inbox: the conversation is theirs now.
              { lastMessageAt: at, status: 'open', unread: 0, mode: 'human', modeSetBy: 'owner', needsHuman: false, handoverReason: null, draft: Prisma.DbNull, awaiting: Prisma.DbNull }
            : {
                lastMessageAt: at,
                lastInboundAt: conv.lastInboundAt && conv.lastInboundAt > at ? conv.lastInboundAt : at,
                unread: { increment: 1 },
                status: 'open',
                ...(follows ? { mode: modeFor(settings, m.kind), modeSetBy: 'settings' } : {}),
                ...(reopened ? { needsHuman: false, handoverReason: null, awaiting: Prisma.DbNull } : {}),
                // The draft answered an earlier message.
                draft: Prisma.DbNull
              }
        })
        await tx.channel.update({ where: { id: m.channelId }, data: { lastActivityAt: new Date() } })
        if (!m.fromBusiness && Date.now() - at.getTime() < ANSWER_WITHIN_MS) {
          await this.automations.emit(m.businessId, [{ type: 'message.received', subjectId: conv.id, dedupeKey: `message:${message.id}`, occurredAt: at, payload: { conversationId: conv.id, messageId: message.id, text: text ?? '', attachment: m.attachment, first } }], tx)
        }
        await this.events.publish(m.businessId, 'inbox.changed', INBOX_DEPENDENTS, tx)
        return { status: 'stored' as const, conversationId: conv.id, messageId: message.id }
      })
      .catch((e: unknown) => {
        if (isUniqueViolation(e)) return { status: 'duplicate' as const }
        throw e
      })
    this.events.wake()
    if (result.status === 'stored') await this.automations.kick(m.businessId)
    return result
  }

  /** The platform echoes what NEXORA itself sent; that isn't the owner taking over. */
  private async isOurOwn(m: IncomingMessage, contactId: string, text: string | null): Promise<boolean> {
    if (!text) return false
    const recent = await this.db.message.findMany({
      where: { businessId: m.businessId, direction: 'out', createdAt: { gte: new Date(Date.now() - 5 * 60_000) }, conversation: { contactId, channelId: m.channelId } },
      select: { text: true, providerMessageId: true }
    })
    // Still on its way out, or one part of a long message that was sent in pieces.
    return recent.some((r) => (r.text === text && !r.providerMessageId) || (text.length > 200 && (r.text ?? '').includes(text)))
  }

  /**
   * The same person across visits: by their address on this channel, or, for WhatsApp, by the same
   * phone number on the other WhatsApp connection. Names alone never join two people.
   */
  private async contactFor(m: IncomingMessage, addresses: string[]): Promise<string> {
    const kinds = WHATSAPP.includes(m.kind) ? WHATSAPP : [m.kind]
    const known = await this.db.contactIdentity.findMany({ where: { businessId: m.businessId, channelKind: { in: kinds }, externalId: { in: addresses } }, include: { contact: { select: { name: true } } } })
    const match = known.find((k) => k.channelKind === m.kind) ?? known[0]
    const name = m.fromBusiness ? '' : m.name.trim().slice(0, 191)
    let contactId = match?.contactId
    if (!contactId) {
      try {
        contactId = (await this.db.contact.create({ data: { businessId: m.businessId, name: name || label(m.kind, addresses[0]!), identities: { create: addresses.map((externalId) => ({ businessId: m.businessId, channelKind: m.kind, externalId })) } } })).id
      } catch (e) {
        // Two first messages at once: the other one created the contact.
        if (!isUniqueViolation(e)) throw e
        contactId = (await this.db.contactIdentity.findFirstOrThrow({ where: { businessId: m.businessId, channelKind: m.kind, externalId: { in: addresses } } })).contactId
      }
    } else {
      const missing = addresses.filter((a) => !known.some((k) => k.channelKind === m.kind && k.externalId === a))
      if (missing.length) await this.db.contactIdentity.createMany({ data: missing.map((externalId) => ({ businessId: m.businessId, contactId: contactId!, channelKind: m.kind, externalId })), skipDuplicates: true })
      if (name && match && addresses.some((a) => match.contact.name === label(m.kind, a))) await this.db.contact.update({ where: { id: contactId }, data: { name } })
    }
    return contactId
  }

  /**
   * Recognises a returning customer from an order known to be theirs (a number WhatsApp verified, or
   * an order they proved). Keeps the first link: one person doesn't become another.
   */
  async linkCustomer(businessId: string, conversationId: string, orderId: string): Promise<void> {
    const [conv, order] = await Promise.all([
      this.db.conversation.findFirst({ where: { id: conversationId, businessId }, select: { orderId: true, contactId: true, contact: { select: { customerId: true } } } }),
      this.db.order.findFirst({ where: { id: orderId, businessId }, select: { id: true, customerId: true } })
    ])
    if (!conv || !order) return
    if (!conv.orderId) await this.db.conversation.update({ where: { id: conversationId }, data: { orderId: order.id } })
    if (!conv.contact.customerId && order.customerId) await this.db.contact.update({ where: { id: conv.contactId }, data: { customerId: order.customerId } })
    if (!conv.orderId || (!conv.contact.customerId && order.customerId)) await this.events.publish(businessId, 'inbox.changed', ['inbox.list'])
  }

  /** WhatsApp confirmed this number: the same number on an order means it's that customer. */
  private async recognise(businessId: string, contactId: string, kind: ChannelKind, addresses: string[]): Promise<void> {
    const phone = WHATSAPP.includes(kind) ? addresses.find((a) => /^\d{7,15}$/.test(a)) : undefined
    if (!phone) return
    const contact = await this.db.contact.findUniqueOrThrow({ where: { id: contactId }, select: { customerId: true } })
    if (contact.customerId) return
    const tail = { endsWith: phone.slice(-7) }
    const orders = await this.db.order.findMany({ where: { businessId, isTest: false, customerId: { not: null }, OR: [{ phone: tail }, { customer: { phone: tail } }] }, select: { customerId: true, phone: true, customer: { select: { phone: true } } }, orderBy: { placedAt: 'desc' }, take: 50 })
    const match = orders.find((o) => samePhone(phone, o.phone) || samePhone(phone, o.customer?.phone ?? null))
    if (match) await this.db.contact.update({ where: { id: contactId }, data: { customerId: match.customerId } })
  }

  /** Delivery and read receipts. Only ever moves forward; a failure keeps its reason. */
  async updateStatus(businessId: string, providerMessageId: string, status: 'sent' | 'delivered' | 'read' | 'failed', error?: string): Promise<void> {
    const row = await this.db.message.findUnique({ where: { businessId_providerMessageId: { businessId, providerMessageId: providerMessageId.slice(0, 191) } }, select: { id: true, status: true, direction: true } })
    if (!row || row.direction !== 'out') return
    if (status === 'failed' ? ORDER[row.status] >= 2 : ORDER[status] <= ORDER[row.status] && row.status !== 'queued') return
    await this.db.message.update({ where: { id: row.id }, data: { status, error: status === 'failed' ? (error ?? 'The platform couldn’t deliver this message.').slice(0, 300) : null } })
    await this.events.publish(businessId, 'inbox.changed', ['inbox.messages'])
  }

  /** Messenger reports "read everything up to this moment" instead of single messages. */
  async readUpTo(businessId: string, channelId: string, address: string, at: Date): Promise<void> {
    const r = await this.db.message.updateMany({ where: { businessId, direction: 'out', status: { in: ['sent', 'delivered'] }, createdAt: { lte: at }, conversation: { channelId, contact: { identities: { some: { businessId, externalId: address } } } } }, data: { status: 'read' } })
    if (r.count) await this.events.publish(businessId, 'inbox.changed', ['inbox.messages'])
  }

  /* ------------------------------------------------------- who is answering ---- */

  /** Passes a conversation to the owner: the AI stops there and the owner is told why. */
  async handOver(businessId: string, conversationId: string, reason: string): Promise<boolean> {
    const r = await this.db.conversation.updateMany({ where: { id: conversationId, businessId, needsHuman: false }, data: { needsHuman: true, handoverReason: reason.slice(0, 300), handoverAt: new Date(), awaiting: Prisma.DbNull } })
    if (!r.count) return false
    const conv = await this.db.conversation.findUniqueOrThrow({ where: { id: conversationId }, include: { contact: { select: { name: true } }, channel: { select: { kind: true } } } })
    await this.events.publish(businessId, 'inbox.changed', INBOX_DEPENDENTS)
    await this.notifications.notify({
      businessId,
      event: 'new_inquiry',
      title: `${conv.contact.name} needs you`,
      body: `${PLATFORM[conv.channel.kind]}: ${reason}`,
      href: `/inbox/?id=${conversationId}`,
      dedupeKey: `handover:${conversationId}:${conv.handoverAt?.getTime() ?? 0}`
    })
    return true
  }

  async applySettings(businessId: string): Promise<void> {
    const settings = await this.settings.get(businessId, 'ai.support')
    for (const kind of ['wa_baileys', 'wa_cloud', 'messenger', 'instagram'] as const) {
      const mode = modeFor(settings, kind)
      await this.db.conversation.updateMany({ where: { businessId, status: 'open', modeSetBy: 'settings', mode: { not: mode }, channel: { kind } }, data: { mode } })
    }
    await this.events.publish(businessId, 'inbox.changed', INBOX_DEPENDENTS)
  }

  async saveDraft(businessId: string, conversationId: string, draft: Draft): Promise<void> {
    await this.db.conversation.updateMany({ where: { id: conversationId, businessId }, data: { draft: draft as unknown as Prisma.InputJsonValue } })
    await this.events.publish(businessId, 'inbox.changed', ['inbox.list', 'inbox.counts'])
  }

  /* ------------------------------------------------------------- the owner ---- */

  async list(businessId: string, q: InboxQuery): Promise<Conversation[]> {
    const where: Prisma.ConversationWhereInput = { businessId, status: q.view === 'closed' ? 'closed' : 'open' }
    if (q.view === 'needs_human') where.needsHuman = true
    if (q.channel !== 'all') where.channel = { kind: { in: q.channel === 'whatsapp' ? WHATSAPP : [q.channel] } }
    if (q.search) {
      const digits = q.search.replace(/\D/g, '')
      where.OR = [
        { contact: { name: { contains: q.search } } },
        { messages: { some: { text: { contains: q.search } } } },
        { order: { number: { contains: q.search } } },
        ...(digits.length >= 4 ? [{ contact: { identities: { some: { externalId: { contains: digits } } } } }] : [])
      ]
    }
    const rows = await this.db.conversation.findMany({ where, include: withDetails, orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], take: 200 })
    return Promise.all(rows.map((r) => this.toApi(r)))
  }

  async get(businessId: string, id: string): Promise<Conversation> {
    const row = await this.db.conversation.findFirst({ where: { id, businessId }, include: withDetails })
    if (!row) throw notFound('conversation')
    return this.toApi(row)
  }

  async counts(businessId: string): Promise<{ open: number; needs_human: number; closed: number; unread: number }> {
    const [open, needs_human, closed, unread] = await Promise.all([
      this.db.conversation.count({ where: { businessId, status: 'open' } }),
      this.db.conversation.count({ where: { businessId, status: 'open', needsHuman: true } }),
      this.db.conversation.count({ where: { businessId, status: 'closed' } }),
      this.db.conversation.count({ where: { businessId, status: 'open', unread: { gt: 0 } } })
    ])
    return { open, needs_human, closed, unread }
  }

  async messages(businessId: string, conversationId: string): Promise<Message[]> {
    if (!(await this.db.conversation.findFirst({ where: { id: conversationId, businessId }, select: { id: true } }))) throw notFound('conversation')
    const rows = await this.db.message.findMany({ where: { conversationId, businessId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 300 })
    return rows.reverse().map(toMessage)
  }

  /** The owner writes. In a conversation the AI was answering, that takes it over. */
  async send(businessId: string, conversationId: string, text: string, requestId: string): Promise<Message> {
    const conv = await this.db.conversation.findFirst({ where: { id: conversationId, businessId } })
    if (!conv) throw notFound('conversation')
    // The same message pressed or delivered twice: the first one counts.
    const twice = await this.db.message.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey: `owner:${requestId}` } } })
    if (twice && twice.conversationId === conv.id && twice.status !== 'failed') return toMessage(twice)
    // First, so the AI can't answer while this is on its way.
    const before = { mode: conv.mode, modeSetBy: conv.modeSetBy, needsHuman: conv.needsHuman, handoverReason: conv.handoverReason }
    await this.db.conversation.update({ where: { id: conv.id }, data: { needsHuman: false, handoverReason: null, ...(conv.mode === 'auto' ? { mode: 'human', modeSetBy: 'owner' } : {}) } })
    const r = await this.messaging.reply({ businessId, conversationId, text, idempotencyKey: `owner:${requestId}`, author: 'owner' })
    if (r.status === 'skipped') {
      await this.db.conversation.update({ where: { id: conv.id }, data: before })
      throw conflict(r.reason)
    }
    const row = r.status === 'sent' ? await this.db.message.findUnique({ where: { id: r.messageId } }) : await this.db.message.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey: `owner:${requestId}` } } })
    await this.db.conversation.update({ where: { id: conv.id }, data: { draft: Prisma.DbNull, unread: 0, status: 'open', awaiting: Prisma.DbNull } })
    await this.events.publish(businessId, 'inbox.changed', INBOX_DEPENDENTS)
    if (!row) throw conflict('The message wasn’t sent. Please try again.')
    return toMessage(row)
  }

  async markRead(businessId: string, id: string): Promise<void> {
    const r = await this.db.conversation.updateMany({ where: { id, businessId, unread: { gt: 0 } }, data: { unread: 0 } })
    if (r.count) await this.events.publish(businessId, 'inbox.changed', ['inbox.list', 'inbox.counts'])
  }

  /** The owner decides who answers. Giving it back to the AI also clears "needs you". */
  async setMode(businessId: string, id: string, mode: ConversationMode): Promise<Conversation> {
    const r = await this.db.conversation.updateMany({ where: { id, businessId }, data: { mode, modeSetBy: 'owner', ...(mode === 'human' ? { draft: Prisma.DbNull } : { needsHuman: false, handoverReason: null }) } })
    if (!r.count) throw notFound('conversation')
    await this.events.publish(businessId, 'inbox.changed', INBOX_DEPENDENTS)
    return this.get(businessId, id)
  }

  async setStatus(businessId: string, id: string, status: 'open' | 'closed'): Promise<Conversation> {
    const r = await this.db.conversation.updateMany({ where: { id, businessId }, data: { status, ...(status === 'closed' ? { unread: 0, needsHuman: false, handoverReason: null, draft: Prisma.DbNull, awaiting: Prisma.DbNull, modeSetBy: 'settings' } : {}) } })
    if (!r.count) throw notFound('conversation')
    await this.events.publish(businessId, 'inbox.changed', INBOX_DEPENDENTS)
    return this.get(businessId, id)
  }

  async discardDraft(businessId: string, id: string): Promise<Conversation> {
    const r = await this.db.conversation.updateMany({ where: { id, businessId }, data: { draft: Prisma.DbNull } })
    if (!r.count) throw notFound('conversation')
    await this.events.publish(businessId, 'inbox.changed', ['inbox.list', 'inbox.counts'])
    return this.get(businessId, id)
  }

  private async toApi(r: Row): Promise<Conversation> {
    const kind = r.channel.kind
    const last = r.messages[0]
    const address = r.contact.identities.filter((i) => i.channelKind === kind)
    const phone = address.find((i) => /^\d{7,15}$/.test(i.externalId))
    const windowEndsAt = kind !== 'wa_baileys' && r.lastInboundAt ? new Date(r.lastInboundAt.getTime() + REPLY_WINDOW_MS) : null
    let replyBlocked: string | null = null
    if (r.channel.status !== 'connected') replyBlocked = `${PLATFORM[kind]} (${r.channel.label}) isn’t connected right now.`
    else if (kind !== 'wa_baileys' && (!windowEndsAt || windowEndsAt.getTime() < Date.now())) replyBlocked = `${PLATFORM[kind]} only allows replies for 24 hours after the customer’s last message. You can write again once they do.`
    const draft = r.draft as unknown as Draft | null
    return {
      id: r.id,
      channel: kind === 'messenger' || kind === 'instagram' ? kind : 'whatsapp',
      provider: kind === 'wa_baileys' || kind === 'wa_cloud' ? kind : null,
      contact: { name: r.contact.name, handle: WHATSAPP.includes(kind) ? (phone ? `+${phone.externalId}` : 'WhatsApp user') : PLATFORM[kind] },
      lastMessage: { text: last ? textOf(last) : '', at: (last?.createdAt ?? r.createdAt).toISOString(), direction: last?.direction ?? 'in', author: last ? writtenBy(last.author) : 'customer' },
      unread: r.unread,
      status: r.status,
      mode: r.mode,
      needsHuman: r.needsHuman,
      windowEndsAt: windowEndsAt?.toISOString() ?? null,
      orderId: r.orderId,
      handoverReason: r.needsHuman ? r.handoverReason : null,
      draft: draft ? { text: draft.text, sources: draft.sources, at: draft.at } : null,
      customer: r.contact.customer ? { name: r.contact.customer.name, orders: r.contact.customer._count.orders } : null,
      replyBlocked
    }
  }
}

const label = (kind: ChannelKind, address: string) => (/^\d{7,15}$/.test(address) && WHATSAPP.includes(kind) ? `+${address}` : `${PLATFORM[kind]} customer`)

function textOf(m: { text: string | null; content: Prisma.JsonValue }): string {
  const attachment = (m.content as { attachment?: string } | null)?.attachment
  return [attachment ? `[${attachment}]` : '', m.text ?? ''].filter(Boolean).join(' ')
}

/** The database calls messages from automations `system`; the app calls them `automation`. */
const writtenBy = (a: MessageAuthor): Message['author'] => (a === 'system' ? 'automation' : a)

function toMessage(m: Prisma.MessageGetPayload<object>): Message {
  const sources = (m.content as { sources?: string[] } | null)?.sources ?? []
  return {
    id: m.id,
    direction: m.direction,
    author: writtenBy(m.author),
    text: textOf(m),
    at: m.createdAt.toISOString(),
    status: m.status === 'queued' ? (m.error ? 'failed' : 'sending') : m.status === 'received' ? 'delivered' : m.status,
    error: m.error,
    sources
  }
}
