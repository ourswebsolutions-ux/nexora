import { z } from 'zod'
import { Id, Timestamp } from './common'
import { WhatsAppProvider } from './integrations'

export const Channel = z.enum(['whatsapp', 'messenger', 'instagram'])
export type Channel = z.infer<typeof Channel>

/** auto: AI replies itself · suggest: AI drafts, the owner sends · human: AI stays silent. */
export const ConversationMode = z.enum(['auto', 'suggest', 'human'])
export type ConversationMode = z.infer<typeof ConversationMode>

export const ConversationStatus = z.enum(['open', 'closed'])

export const Conversation = z.object({
  id: Id,
  channel: Channel,
  provider: WhatsAppProvider.nullable(),
  contact: z.object({ name: z.string(), handle: z.string() }),
  /** author: who wrote it, so a preview never calls an AI reply the owner's. */
  lastMessage: z.object({ text: z.string(), at: Timestamp, direction: z.enum(['in', 'out']), author: z.enum(['customer', 'ai', 'owner', 'automation']).default('customer') }),
  unread: z.number().int().min(0),
  status: ConversationStatus,
  mode: ConversationMode,
  /** Set when the AI escalated or a rule asked for a person. */
  needsHuman: z.boolean(),
  /** End of the platform's free-reply window (24 h after the customer's last message), if any. */
  windowEndsAt: Timestamp.nullable(),
  orderId: z.string().nullable(),
  /** Why a person is needed, when needsHuman is set. */
  handoverReason: z.string().nullable().default(null),
  /** An AI draft waiting for the owner to send, change or discard. */
  draft: z.object({ text: z.string(), sources: z.array(z.string()), at: Timestamp }).nullable().default(null),
  /** A customer recognised from the store's records, by a phone number the platform verified or an order they proved is theirs. */
  customer: z.object({ name: z.string(), orders: z.number().int() }).nullable().default(null),
  /** Why the owner can't write now (e.g. the platform's 24-hour window closed), or null when they can. */
  replyBlocked: z.string().nullable().default(null)
})
export type Conversation = z.infer<typeof Conversation>

export const MessageStatus = z.enum(['sending', 'sent', 'delivered', 'read', 'failed'])
export const Message = z.object({
  id: Id,
  direction: z.enum(['in', 'out']),
  author: z.enum(['customer', 'ai', 'owner', 'automation']),
  text: z.string(),
  at: Timestamp,
  status: MessageStatus,
  /** Why it wasn't delivered. */
  error: z.string().nullable().default(null),
  /** For AI replies: what the answer was based on. */
  sources: z.array(z.string()).default([])
})
export type Message = z.infer<typeof Message>

export const InboxQuery = z.object({
  channel: z.union([Channel, z.literal('all')]).default('all'),
  view: z.enum(['open', 'needs_human', 'closed']).default('open'),
  search: z.string().trim().max(100).default('')
})
export type InboxQuery = z.infer<typeof InboxQuery>

export const SendMessageInput = z.object({ id: Id, text: z.string().trim().min(1, 'Write a message').max(4000), /** Made by the app per message, so the same one is never sent twice. */ requestId: z.string().regex(/^[\w-]{8,64}$/).optional() })
export const SetModeInput = z.object({ id: Id, mode: ConversationMode })
export const SetStatusInput = z.object({ id: Id, status: ConversationStatus })

export const Suggestion = z.object({
  text: z.string(),
  /** What the draft was based on, e.g. "Product: Linen throw — stock 14". */
  sources: z.array(z.string())
})
export type Suggestion = z.infer<typeof Suggestion>
