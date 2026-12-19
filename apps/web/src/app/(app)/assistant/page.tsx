'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Check, ChevronDown, History, Megaphone, MessagesSquare, Package, Plus, Send, ShoppingBag, Sparkles, Trash2, TrendingDown, TrendingUp, TriangleAlert } from 'lucide-react'
import type { AssistantMessage, AssistantThread } from '@nexora/shared'
import { Button, ConfirmDialog, EmptyState, Popover, PopoverClose, PopoverContent, PopoverTrigger, Skeleton, Textarea, cn } from '@nexora/ui'
import { ConnectPrompt, ErrorState, useConnected } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { errorMessage } from '@/lib/api/types'
import { useFormat } from '@/lib/format'
import { useUrlState } from '@/lib/url-state'

const STARTERS: { q: string; icon: React.ReactNode }[] = [
  { q: 'How many orders did I receive today?', icon: <ShoppingBag /> },
  { q: 'What was my profit this week?', icon: <TrendingUp /> },
  { q: 'Which product is performing best?', icon: <Package /> },
  { q: 'How much did I spend on ads?', icon: <Megaphone /> },
  { q: 'Which campaigns are underperforming?', icon: <TrendingDown /> },
  { q: 'Show me unanswered customer messages.', icon: <MessagesSquare /> }
]

/** The records an answer is based on, with the figures exactly as NEXORA read them. */
function Sources({ m }: { m: AssistantMessage }) {
  if (!m.sources.length) return null
  return (
    <details className="group mt-2 rounded-lg border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs text-fg-muted hover:text-fg [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-3.5 -rotate-90 transition-transform group-open:rotate-0" aria-hidden />
        <span className="min-w-0 truncate">Based on {[...new Set(m.sources.map((s) => s.label))].join(', ')}</span>
      </summary>
      <div className="divide-y divide-line border-t border-line">
        {m.sources.map((s, i) => (
          <section key={i} className="px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-xs font-medium text-fg">
                {s.label}
                {s.period ? <span className="ml-1.5 font-normal text-fg-subtle">{s.period}</span> : null}
              </p>
              {s.href ? (
                <Link href={s.href} className="inline-flex shrink-0 items-center gap-1 text-xs text-accent hover:underline">
                  Open <ArrowRight className="size-3" aria-hidden />
                </Link>
              ) : null}
            </div>
            {s.facts.length ? (
              <dl className="mt-1.5 grid max-h-64 gap-x-6 gap-y-1 overflow-y-auto sm:grid-cols-2">
                {s.facts.map((f, j) => (
                  <div key={j} className="flex items-baseline justify-between gap-3 text-xs">
                    <dt className="min-w-0 truncate text-fg-muted" title={f.label}>
                      {f.label}
                    </dt>
                    <dd className="max-w-[65%] text-right tabular-nums text-fg">{f.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </section>
        ))}
      </div>
    </details>
  )
}

function Answer({ m, last, onAsk, busy }: { m: AssistantMessage; last: boolean; onAsk: (q: string) => void; busy: boolean }) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
        <Sparkles className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">{m.text}</p>
        {m.verified === false ? (
          <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-warning-soft px-3 py-2 text-xs text-fg">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
            <span>NEXORA couldn’t find these figures in your records, so don’t rely on them: {m.unverified.join(', ')}</span>
          </p>
        ) : null}
        <Sources m={m} />
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-fg-subtle">
          {m.verified && m.sources.length ? (
            <span className="inline-flex items-center gap-1">
              <Check className="size-3 text-success" aria-hidden /> Figures match your records
            </span>
          ) : null}
          {m.model ? <span>{m.model}</span> : null}
        </p>
        {last && m.suggestions.length ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {m.suggestions.map((s) => (
              <button key={s} type="button" disabled={busy} onClick={() => onAsk(s)} className="rounded-full border border-line px-3 py-1 text-left text-xs text-fg-muted transition-colors hover:border-line-strong hover:text-fg disabled:opacity-50">
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function Earlier({ threads, current, onOpen, onDelete }: { threads: AssistantThread[]; current: string | null; onOpen: (id: string) => void; onDelete: (t: AssistantThread) => void }) {
  const fmt = useFormat()
  return (
    <ul className="flex flex-col gap-0.5">
      {threads.map((t) => (
        <li key={t.id} className={cn('group flex items-center rounded-lg transition-colors', t.id === current ? 'bg-accent/6' : 'hover:bg-muted')}>
          <PopoverClose asChild>
            <button type="button" onClick={() => onOpen(t.id)} aria-current={t.id === current || undefined} className="min-w-0 flex-1 px-2.5 py-2 text-left">
              <span className="block truncate text-[13px] text-fg">{t.title}</span>
              <span className="block text-2xs text-fg-subtle">{fmt.relative(t.updatedAt)}</span>
            </button>
          </PopoverClose>
          <Button variant="ghost" size="icon-sm" className="mr-1" aria-label={`Delete “${t.title}”`} onClick={() => onDelete(t)}>
            <Trash2 />
          </Button>
        </li>
      ))}
    </ul>
  )
}

function AssistantView() {
  const url = useUrlState()
  const id = url.get('id')
  const connected = useConnected()
  const ready = connected.any('openai', 'gemini', 'claude')
  const threads = useApi('assistant.threads', {})
  const messages = useApi('assistant.messages', { id: id ?? '' }, { enabled: !!id, placeholderData: undefined })
  const [text, setText] = useState('')
  const [asking, setAsking] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<AssistantThread | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const ask = useApiMutation('assistant.ask', {
    silent: true,
    invalidates: ['assistant.threads', 'assistant.messages'],
    onSuccess: (o) => {
      setAsking(null)
      if (o.thread.id !== id) url.set({ id: o.thread.id })
    }
  })
  const del = useApiMutation('assistant.deleteThread', {
    invalidates: ['assistant.threads'],
    onSuccess: (_, input) => {
      setDeleting(null)
      if (input.id === id) url.set({ id: null })
    }
  })
  const submit = (q: string) => {
    const question = q.trim()
    if (question.length < 2 || ask.isPending || !ready) return
    setAsking(question)
    setText('')
    ask.mutate({ threadId: id, question }, { onError: () => (setAsking(null), setText(question)) })
  }

  const list = id ? (messages.data ?? []) : []
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [list.length, asking])

  const start = () => (url.set({ id: null }), ask.reset())
  const empty = !id && !asking

  return (
    <div className="flex h-[calc(100dvh-3rem)] min-h-0 flex-col lg:h-dvh">
      <header className="flex items-center gap-2 border-b border-line px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1">
          <h1 className="text-[15px] font-semibold">Assistant</h1>
          <p className="truncate text-xs text-fg-muted">Answers from your own records. It only reads: it never sends, changes or spends anything.</p>
        </div>
        {threads.data?.length ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" aria-label="Earlier conversations">
                <History />
                <span className="max-sm:hidden">Earlier</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-96 w-80 overflow-y-auto p-1.5">
              <Earlier threads={threads.data} current={id} onOpen={(t) => url.set({ id: t })} onDelete={setDeleting} />
            </PopoverContent>
          </Popover>
        ) : null}
        {id ? (
          <Button size="sm" onClick={start}>
            <Plus />
            <span className="max-sm:hidden">New</span>
          </Button>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6" aria-live="polite">
        <div className="mx-auto flex max-w-2xl flex-col gap-6">
          {!connected.loading && !ready ? (
            <ConnectPrompt kinds={['openai', 'gemini', 'claude']} title="Connect an AI provider" description="Then you can ask questions about your orders, profit, ads and customers in plain words." />
          ) : empty ? (
            <>
              <EmptyState icon={<Sparkles />} title="Ask about your business" description="NEXORA looks the answer up in your orders, costs, ads and messages, and shows you what it used." />
              <div className="grid gap-2 sm:grid-cols-2">
                {STARTERS.map((s) => (
                  <button key={s.q} type="button" onClick={() => submit(s.q)} disabled={!ready} className="group flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left text-[13px] text-fg shadow-sm transition-colors hover:border-line-strong hover:bg-subtle disabled:opacity-50">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent [&_svg]:size-4" aria-hidden>
                      {s.icon}
                    </span>
                    <span className="min-w-0 flex-1">{s.q}</span>
                    <ArrowRight className="size-3.5 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg-muted" aria-hidden />
                  </button>
                ))}
              </div>
            </>
          ) : null}
          {id && messages.isError ? <ErrorState error={messages.error} onRetry={() => messages.refetch()} /> : null}
          {id && messages.isLoading ? <Skeleton className="h-24 rounded-xl" /> : null}
          {list.map((m, i) =>
            m.role === 'owner' ? (
              <p key={m.id} className="ml-auto max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-sm">
                {m.text}
              </p>
            ) : (
              <Answer key={m.id} m={m} last={i === list.length - 1 && !asking} onAsk={submit} busy={ask.isPending} />
            )
          )}
          {asking ? (
            <>
              <p className="ml-auto max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-sm">{asking}</p>
              <div className="flex items-center gap-3 text-[13px] text-fg-muted" role="status">
                <span className="grid size-7 place-items-center rounded-full bg-accent-soft text-accent">
                  <Sparkles className="size-3.5 animate-pulse" aria-hidden />
                </span>
                Looking through your records…
              </div>
            </>
          ) : null}
          {ask.isError && !asking ? (
            <p className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-fg" role="alert">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
              {errorMessage(ask.error)}
            </p>
          ) : null}
          <div ref={endRef} />
        </div>
      </div>

      <div className="border-t border-line px-4 py-3 sm:px-6">
        <form
          className="mx-auto flex max-w-2xl items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            submit(text)
          }}
        >
          <Textarea
            rows={1}
            value={text}
            maxLength={1000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit(text)
              }
            }}
            placeholder="Ask about orders, profit, ads or customers…"
            aria-label="Your question"
            disabled={!ready}
            className="min-h-10 resize-none"
          />
          <Button type="submit" variant="primary" size="icon" loading={ask.isPending} disabled={!ready || text.trim().length < 2} aria-label="Ask">
            {!ask.isPending ? <Send /> : null}
          </Button>
        </form>
      </div>

      <ConfirmDialog open={!!deleting} onOpenChange={(v) => !v && setDeleting(null)} title="Delete this conversation?" description={deleting ? `“${deleting.title}” and its answers are removed. Your records stay.` : undefined} confirmLabel="Delete" tone="danger" loading={del.isPending} onConfirm={() => deleting && del.mutate({ id: deleting.id })} />
    </div>
  )
}

export default function AssistantPage() {
  return (
    <Suspense>
      <AssistantView />
    </Suspense>
  )
}
