'use client'

import { Suspense, useState } from 'react'
import Link from 'next/link'
import { Bot, Send, Sparkles, UserRound } from 'lucide-react'
import { Badge, Button, Input, PageHeader, Panel, PanelHeader, Tabs, buttonClass } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'
import { Notice, useConnected } from '@/components/common'
import { Behaviour } from '@/features/ai/Behaviour'
import { Knowledge } from '@/features/ai/Knowledge'
import { useApiMutation } from '@/lib/api/hooks'
import { useUrlState } from '@/lib/url-state'

function TryIt({ ready }: { ready: boolean }) {
  const [question, setQuestion] = useState('')
  const test = useApiMutation('ai.testReply')
  const r = test.data
  return (
    <Panel className="lg:sticky lg:top-6">
      <PanelHeader title="Try it" description="Nothing is sent to customers." />
        <div className="border-t border-line p-4">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (question.trim()) test.mutate({ message: question })
            }}
          >
            <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. When will my order arrive?" aria-label="Test question" disabled={!ready} />
            <Button type="submit" variant="primary" size="icon" loading={test.isPending} disabled={!ready || !question.trim()} aria-label="Ask">
              {!test.isPending ? <Send /> : null}
            </Button>
          </form>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {['How long does delivery take?', 'What is your return policy?', 'I want a refund'].map((s) => (
              <button key={s} type="button" disabled={!ready} onClick={() => (setQuestion(s), test.mutate({ message: s }))} className="rounded-full border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-line-strong hover:text-fg disabled:opacity-50">
                {s}
              </button>
            ))}
          </div>
          {r ? (
            <div className="mt-4 space-y-3">
              <div className="flex gap-2.5">
                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
                  <Bot className="size-3.5" aria-hidden />
                </span>
                <div className="rounded-2xl rounded-tl-md bg-muted px-3.5 py-2 text-[13px] leading-relaxed">{r.reply || <span className="text-fg-muted">The customer would get no reply.</span>}</div>
              </div>
              {r.escalate ? (
                <p className="flex items-start gap-1.5 text-xs text-warning">
                  <UserRound className="mt-px size-3.5 shrink-0" aria-hidden />
                  <span>This conversation would be passed to you. {r.reason}</span>
                </p>
              ) : null}
              {r.sources.length ? <div>
                <p className="mb-1.5 flex items-center gap-1.5 text-xs text-fg-muted">
                  <Sparkles className="size-3.5" aria-hidden /> Based on
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {r.sources.map((s) => (
                    <Badge key={s} className="font-normal">
                      {s}
                    </Badge>
                  ))}
                </div>
              </div> : null}
              {r.model ? <p className="text-2xs text-fg-subtle">{[r.provider, r.model].filter(Boolean).join(' · ')}</p> : null}
            </div>
          ) : null}
        </div>
    </Panel>
  )
}

function SupportView() {
  const url = useUrlState()
  const connected = useConnected()
  const tab = url.get('tab') === 'behaviour' ? 'behaviour' : 'knowledge'
  const ready = connected.any('openai', 'gemini', 'claude')
  return (
    <Page>
      <PageHeader title="AI support" />
      {!connected.loading && !ready ? (
        <Notice
          className="mt-5"
          action={
            <Link href="/settings/integrations/?connect=openai" className={buttonClass('secondary', 'sm')}>
              Add AI provider
            </Link>
          }
        >
          Add OpenAI, Google Gemini or Anthropic Claude to let AI answer customers. You can prepare the knowledge now.
        </Notice>
      ) : null}
      <Tabs
        className="mt-5"
        label="Section"
        value={tab}
        onChange={(t) => url.set({ tab: t === 'knowledge' ? null : t })}
        options={[
          { value: 'knowledge', label: 'Knowledge' },
          { value: 'behaviour', label: 'How it answers' }
        ]}
      />
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[1fr_360px]">
        <div>{tab === 'knowledge' ? <Knowledge /> : <Behaviour />}</div>
        <TryIt ready={ready} />
      </div>
    </Page>
  )
}

export default function SupportPage() {
  return (
    <Suspense>
      <SupportView />
    </Suspense>
  )
}
