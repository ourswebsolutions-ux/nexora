'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Bot, Check, CheckCheck, MessagesSquare, Inbox as InboxIcon, Search, Send, ShoppingBag, Sparkles, UserRound } from 'lucide-react'
import type { Channel, Conversation, ConversationMode, IntegrationKind, Message } from '@nexora/shared'
import { Avatar, Badge, Button, EmptyState, Input, Segmented, Select, Skeleton, Textarea, Tooltip, buttonClass, cn } from '@nexora/ui'
import { ConnectPrompt, ErrorState, Notice, useConnected } from '@/components/common'
import { BrandMark } from '@/features/integrations/BrandLogo'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { newId } from '@/lib/id'
import { useDebouncedParam, useUrlState } from '@/lib/url-state'

const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' }
const CHANNEL_KIND: Record<Channel, IntegrationKind> = { whatsapp: 'wa_cloud', messenger: 'messenger', instagram: 'instagram' }
const PREFIX: Record<Conversation['lastMessage']['author'], string> = { customer: '', owner: 'You: ', ai: 'AI: ', automation: 'Automatic: ' }
const MODE_HELP: Record<ConversationMode, string> = {
  auto: 'AI answers this customer by itself and hands over when it isn’t sure.',
  suggest: 'AI drafts replies. Nothing is sent until you press Send.',
  human: 'AI stays silent. You reply yourself.'
}

function ConversationRow({ c, active, onSelect }: { c: Conversation; active: boolean; onSelect: () => void }) {
  const fmt = useFormat()
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active || undefined}
        className={cn('flex w-full gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors', active ? 'bg-accent/6' : 'hover:bg-muted')}
      >
        <Avatar name={c.contact.name} size={34} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={cn('truncate text-[13px]', c.unread ? 'font-semibold text-fg' : 'font-medium text-fg')}>{c.contact.name}</span>
            <span className="ml-auto shrink-0 text-2xs text-fg-subtle">{fmt.relative(c.lastMessage.at)}</span>
          </span>
          <span className="mt-0.5 flex items-center gap-1.5">
            <span className={cn('truncate text-xs', c.unread ? 'text-fg' : 'text-fg-muted')}>
              {c.lastMessage.direction === 'out' ? PREFIX[c.lastMessage.author] : ''}
              {c.lastMessage.text}
            </span>
            {c.unread ? <span className="ml-auto grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-full bg-accent px-1 text-2xs font-semibold text-accent-fg">{c.unread}</span> : null}
          </span>
          <span className="mt-1.5 flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-2xs text-fg-subtle">
              <BrandMark kind={CHANNEL_KIND[c.channel]} className="size-3" />
              {CHANNEL_LABEL[c.channel]}
            </span>
            {c.needsHuman ? (
              <Badge tone="danger" className="h-4.5 text-2xs">
                Needs you
              </Badge>
            ) : c.draft ? (
              <Badge tone="info" className="h-4.5 text-2xs">
                Draft ready
              </Badge>
            ) : c.mode !== 'auto' ? (
              <span className="text-2xs text-fg-subtle">· {c.mode === 'human' ? 'You reply' : 'AI suggests'}</span>
            ) : null}
          </span>
        </span>
      </button>
    </li>
  )
}

function Bubble({ m }: { m: Message }) {
  const fmt = useFormat()
  const out = m.direction === 'out'
  const who = m.author === 'ai' ? 'AI' : m.author === 'automation' ? 'Automatic' : m.author === 'owner' ? 'You' : null
  return (
    <div className={cn('flex', out ? 'justify-end' : 'justify-start')}>
      <div className={cn('max-w-[78%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed', out ? (m.author === 'owner' ? 'rounded-br-md bg-accent text-accent-fg' : 'rounded-br-md bg-accent-soft text-fg') : 'rounded-bl-md bg-muted text-fg')}>
        <p className="whitespace-pre-wrap break-words">{m.text}</p>
        {m.sources.length ? <p className="mt-1.5 border-t border-fg/10 pt-1.5 text-2xs text-fg-muted">Based on {m.sources.join(', ')}</p> : null}
        {m.status === 'failed' ? <p className={cn('mt-1.5 text-2xs', m.author === 'owner' ? 'text-accent-fg' : 'text-danger')}>{m.error ?? 'This message wasn’t delivered.'}</p> : null}
        <p className={cn('mt-1 flex items-center justify-end gap-1 text-2xs', m.author === 'owner' ? 'text-accent-fg/75' : 'text-fg-subtle')}>
          {who ? <span>{who} ·</span> : null}
          <time dateTime={m.at}>{fmt.time(m.at)}</time>
          {out ? m.status === 'read' ? <CheckCheck className="size-3" aria-label="Read" /> : m.status === 'delivered' ? <CheckCheck className="size-3 opacity-60" aria-label="Delivered" /> : m.status === 'failed' ? <span className="font-semibold">Not sent</span> : <Check className="size-3" aria-label="Sent" /> : null}
        </p>
      </div>
    </div>
  )
}

const INV = ['inbox.list', 'inbox.counts', 'inbox.messages', 'dashboard.summary'] as const

function Thread({ c, onBack }: { c: Conversation; onBack: () => void }) {
  const fmt = useFormat()
  const messages = useApi('inbox.messages', { id: c.id }, { refetchInterval: 10_000 })
  const [text, setText] = useState('')
  const [sources, setSources] = useState<string[] | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const markRead = useApiMutation('inbox.markRead', { invalidates: ['inbox.list', 'inbox.counts'], silent: true })
  // One id per message: pressing Send again after a lost connection can't send it twice.
  const requestId = useRef(newId())
  const send = useApiMutation('inbox.send', { invalidates: [...INV], onSuccess: () => (setText(''), setSources(null), (requestId.current = newId())) })
  const discard = useApiMutation('inbox.discardDraft', { invalidates: ['inbox.list'] })
  const write = (t: string) => {
    requestId.current = newId()
    setText(t)
  }
  const submit = (t: string) => {
    if (t.trim() && !send.isPending) send.mutate({ id: c.id, text: t.trim(), requestId: requestId.current })
  }
  const setMode = useApiMutation('inbox.setMode', { invalidates: ['inbox.list', 'inbox.counts'] })
  const setStatus = useApiMutation('inbox.setStatus', { invalidates: ['inbox.list', 'inbox.counts'], success: (o) => (o.status === 'closed' ? 'Conversation closed' : 'Conversation reopened') })
  const suggest = useApiMutation('inbox.suggest', { onSuccess: (s) => (write(s.text), setSources(s.sources)) })

  useEffect(() => {
    if (c.unread > 0) markRead.mutate({ id: c.id })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mark read once per opened conversation
  }, [c.id])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.data?.length, c.id])

  const blocked = !!c.replyBlocked
  const first = c.contact.name.split(' ')[0]

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onBack} aria-label="Back to conversations">
          <ArrowLeft />
        </Button>
        <Avatar name={c.contact.name} size={32} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold">{c.contact.name}</p>
          <p className="flex min-w-0 items-center gap-1 text-xs text-fg-muted">
            <BrandMark kind={CHANNEL_KIND[c.channel]} className="size-3" />
            <span className="truncate">
              {CHANNEL_LABEL[c.channel]} · {c.contact.handle}
              {c.customer ? ` · ${c.customer.orders} order${c.customer.orders === 1 ? '' : 's'}${c.customer.name && c.customer.name !== c.contact.name ? ` as ${c.customer.name}` : ''}` : ''}
            </span>
          </p>
        </div>
        {c.orderId ? (
          <Link href={`/orders/?id=${c.orderId}`} className={buttonClass('secondary', 'sm')}>
            <ShoppingBag />
            Order
          </Link>
        ) : null}
        <Button size="sm" onClick={() => setStatus.mutate({ id: c.id, status: c.status === 'open' ? 'closed' : 'open' })} loading={setStatus.isPending}>
          {c.status === 'open' ? 'Close' : 'Reopen'}
        </Button>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-subtle px-4 py-2">
        <Segmented
          size="sm"
          label="Who replies"
          value={c.mode}
          onChange={(mode) => setMode.mutate({ id: c.id, mode })}
          options={[
            { value: 'auto', label: <><Bot className="size-3.5" aria-hidden /> AI replies</> },
            { value: 'suggest', label: <><Sparkles className="size-3.5" aria-hidden /> AI suggests</> },
            { value: 'human', label: <><UserRound className="size-3.5" aria-hidden /> You reply</> }
          ]}
        />
        <p className="text-xs text-fg-muted">{MODE_HELP[c.mode]}</p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
        {messages.isError ? (
          <ErrorState error={messages.error} onRetry={() => messages.refetch()} />
        ) : !messages.data ? (
          <div className="space-y-3">
            <Skeleton className="h-12 w-2/3" />
            <Skeleton className="ml-auto h-12 w-1/2" />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {messages.data.map((m) => (
              <Bubble key={m.id} m={m} />
            ))}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="border-t border-line p-3">
        {c.needsHuman ? (
          <Notice
            tone="warning"
            className="mb-2"
            action={
              c.mode !== 'human' ? (
                <Button size="sm" variant="ghost" onClick={() => setMode.mutate({ id: c.id, mode: c.mode })} loading={setMode.isPending}>
                  Let AI continue
                </Button>
              ) : null
            }
          >
            <span className="font-medium">{first} needs you.</span> {c.handoverReason ?? ''} {c.mode !== 'human' ? 'AI stays silent here until you answer or let it continue.' : ''}
          </Notice>
        ) : null}
        {c.replyBlocked ? (
          <Notice tone="info" className="mb-2">
            {c.replyBlocked}
          </Notice>
        ) : null}
        {c.draft && !text ? (
          <section className="mb-2 rounded-lg border border-accent/30 bg-accent-soft px-3.5 py-3" aria-label="Reply prepared by AI">
            <p className="flex items-center gap-1.5 text-xs font-medium text-fg">
              <Sparkles className="size-3.5 text-accent" aria-hidden />
              AI prepared this reply. It is not sent yet.
            </p>
            <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-fg">{c.draft.text}</p>
            {c.draft.sources.length ? <p className="mt-1.5 text-2xs text-fg-muted">Based on {c.draft.sources.join(', ')}</p> : null}
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button size="sm" variant="primary" loading={send.isPending} disabled={blocked} onClick={() => submit(c.draft!.text)}>
                {!send.isPending ? <Send /> : null}
                Send
              </Button>
              <Button size="sm" disabled={blocked} onClick={() => (write(c.draft!.text), setSources(c.draft!.sources))}>
                Change it
              </Button>
              <Button size="sm" variant="ghost" loading={discard.isPending} onClick={() => discard.mutate({ id: c.id })}>
                Discard
              </Button>
            </div>
          </section>
        ) : null}
        {sources?.length ? (
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
            <Sparkles className="size-3.5 text-accent" aria-hidden />
            Based on:
            {sources.map((s) => (
              <Badge key={s} className="font-normal">
                {s}
              </Badge>
            ))}
          </div>
        ) : null}
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            submit(text)
          }}
        >
          <Textarea
            rows={2}
            value={text}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit(text)
              }
            }}
            placeholder={blocked ? 'You can’t write in this conversation right now' : `Reply to ${first}…`}
            disabled={blocked}
            aria-label="Message"
            className="min-h-[60px] resize-none"
          />
          <div className="flex flex-col gap-1.5">
            <Tooltip content="Draft a reply from your store information">
              <Button size="icon" onClick={() => suggest.mutate({ id: c.id })} loading={suggest.isPending} disabled={blocked} aria-label="Suggest a reply">
                {!suggest.isPending ? <Sparkles /> : null}
              </Button>
            </Tooltip>
            <Button type="submit" variant="primary" size="icon" loading={send.isPending} disabled={!text.trim() || blocked} aria-label="Send">
              {!send.isPending ? <Send /> : null}
            </Button>
          </div>
        </form>
        <p className="mt-1.5 text-2xs text-fg-subtle">
          Enter to send · Shift + Enter for a new line · Last message {fmt.relative(c.lastMessage.at)}
        </p>
      </div>
    </div>
  )
}

function InboxView() {
  const url = useUrlState()
  const connected = useConnected()
  const view = (['open', 'needs_human', 'closed'] as const).find((v) => v === url.get('view')) ?? 'open'
  const channel = (['whatsapp', 'messenger', 'instagram'] as const).find((v) => v === url.get('channel')) ?? 'all'
  const [search, setSearch] = useDebouncedParam('q')
  const openId = url.get('id')

  const counts = useApi('inbox.counts', {}, { refetchInterval: 20_000 })
  const list = useApi('inbox.list', { view, channel, search: url.get('q') ?? '' }, { refetchInterval: 15_000 })
  const active = list.data?.find((c) => c.id === openId) ?? null
  // A conversation opened from a link may be outside the current filter: fetch it from the "all" view.
  const fallback = useApi('inbox.list', { view: 'open', channel: 'all', search: '' }, { enabled: !!openId && !active })
  const fallbackClosed = useApi('inbox.list', { view: 'closed', channel: 'all', search: '' }, { enabled: !!openId && !active })
  const current = active ?? fallback.data?.find((c) => c.id === openId) ?? fallbackClosed.data?.find((c) => c.id === openId) ?? null

  const channelKinds = { whatsapp: ['wa_baileys', 'wa_cloud'], messenger: ['messenger'], instagram: ['instagram'] } as const
  const channelConnected = channel === 'all' || connected.any(...channelKinds[channel])
  const anyChannel = connected.any('wa_baileys', 'wa_cloud', 'messenger', 'instagram')

  if (!connected.loading && !anyChannel && !list.data?.length) {
    return (
      <div className="grid min-h-[calc(100dvh-3rem)] place-items-center lg:min-h-dvh">
        <ConnectPrompt kinds={['wa_baileys', 'messenger', 'instagram']} title="Connect a messaging channel" description="Customer messages from WhatsApp, Messenger and Instagram will all appear here, in one place." />
      </div>
    )
  }

  return (
    <div className="flex h-[calc(100dvh-3rem)] min-h-0 lg:h-dvh">
      <section className={cn('flex w-full min-w-0 flex-col border-r border-line lg:w-[340px] lg:shrink-0', current && 'max-lg:hidden')} aria-label="Conversations">
        <div className="space-y-2.5 border-b border-line p-3">
          <div className="flex items-center justify-between">
            <h1 className="text-[15px] font-semibold">Inbox</h1>
            <Select value={channel} onChange={(e) => url.set({ channel: e.target.value === 'all' ? null : e.target.value })} aria-label="Channel" className="w-36">
              <option value="all">All channels</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="messenger">Messenger</option>
              <option value="instagram">Instagram</option>
            </Select>
          </div>
          <Segmented
            size="sm"
            className="w-full [&>button]:flex-1 [&>button]:justify-center"
            label="Show"
            value={view}
            onChange={(v) => url.set({ view: v === 'open' ? null : v })}
            options={[
              { value: 'open', label: 'Open', count: counts.data?.open },
              { value: 'needs_human', label: 'Needs you', count: counts.data?.needs_human },
              { value: 'closed', label: 'Closed' }
            ]}
          />
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or message" className="pl-8" aria-label="Search conversations" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {!channelConnected ? (
            <ConnectPrompt compact kinds={[...channelKinds[channel]]} description={`${CHANNEL_LABEL[channel]} messages will appear here.`} />
          ) : list.isError && !list.data ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : !list.data ? (
            <div className="space-y-1 p-1">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-16" />
              ))}
            </div>
          ) : list.data.length ? (
            <ul className="flex flex-col gap-0.5">
              {list.data.map((c) => (
                <ConversationRow key={c.id} c={c} active={c.id === openId} onSelect={() => url.set({ id: c.id })} />
              ))}
            </ul>
          ) : (
            <EmptyState compact icon={view === 'needs_human' ? <Check /> : <InboxIcon />} title={view === 'needs_human' ? 'No one is waiting for you' : 'No conversations'} description={view === 'needs_human' ? 'Conversations the AI hands over appear here.' : undefined} />
          )}
        </div>
      </section>

      <section className={cn('min-w-0 flex-1', !current && 'max-lg:hidden')} aria-label="Conversation">
        {current ? (
          <Thread key={current.id} c={current} onBack={() => url.set({ id: null })} />
        ) : (
          <div className="grid h-full place-items-center">
            <EmptyState icon={<MessagesSquare />} title="Pick a conversation" description="Choose a conversation on the left to read and reply." />
          </div>
        )}
      </section>
    </div>
  )
}

export default function InboxPage() {
  return (
    <Suspense>
      <InboxView />
    </Suspense>
  )
}
