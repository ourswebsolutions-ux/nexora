'use client'

import Link from 'next/link'
import { ArrowRight, Calculator, Lightbulb, Sparkles } from 'lucide-react'
import type { AiWriting, MissingInfo, Observation } from '@nexora/shared'
import { Badge, Panel, PanelHeader, buttonClass, cn } from '@nexora/ui'

const DOT: Record<Observation['tone'], string> = { neutral: 'bg-fg-subtle', success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger', info: 'bg-info' }

/** Which costs NEXORA still needs, each with the place to add it. */
export function MissingCosts({ items, title = 'Profit can’t be calculated yet', className }: { items: MissingInfo[]; title?: string; className?: string }) {
  if (!items.length) return null
  return (
    <section className={cn('rounded-xl border border-warning/25 bg-warning-soft px-4 py-3', className)} aria-label={title}>
      <p className="flex items-center gap-2 text-[13px] font-semibold text-fg">
        <Calculator className="size-4 shrink-0 text-warning" aria-hidden />
        {title}
      </p>
      <ul className="mt-1.5 space-y-1.5 pl-6">
        {items.map((m) => (
          <li key={m.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-[13px] text-fg-muted">
            <span>{m.text}</span>
            {m.href ? (
              <Link href={m.href} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent hover:underline">
                {m.key === 'product_cost' || m.key === 'shipping_cost' ? 'Add it' : 'Open settings'}
                <ArrowRight className="size-3" aria-hidden />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Facts NEXORA calculated from the records. Kept visibly apart from what AI wrote. */
export function Facts({ items }: { items: Observation[] }) {
  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Calculator className="size-4 text-fg-subtle" aria-hidden />
            What your data shows
          </span>
        }
        description="Calculated by NEXORA from your own records. No AI involved."
      />
      {items.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {items.map((o) => (
            <li key={o.id} className="flex items-start gap-3 px-4 py-3">
              <span className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', DOT[o.tone])} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-fg">{o.title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{o.detail}</p>
              </div>
              {o.href ? (
                <Link href={o.href} className={buttonClass('ghost', 'sm', 'shrink-0')}>
                  Open
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-t border-line px-4 py-4 text-[13px] text-fg-muted">Nothing stands out in this period.</p>
      )}
    </Panel>
  )
}

/** Text written by AI, with the facts each suggestion is based on. Never carried out by itself. */
export function AiText({ ai, facts }: { ai: AiWriting; facts: Observation[] }) {
  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Sparkles className="size-4 text-accent" aria-hidden />
            What AI suggests
          </span>
        }
        description="Advice, not facts. NEXORA never carries it out by itself."
      />
      {ai.unavailable ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-4">
          <p className="text-[13px] text-fg-muted">{ai.unavailable}</p>
          <Link href="/settings/ai/" className={buttonClass('secondary', 'sm')}>
            AI settings
          </Link>
        </div>
      ) : (
        <div className="border-t border-line">
          {ai.summary ? <p className="whitespace-pre-wrap px-4 py-3.5 text-[13px] leading-relaxed text-fg">{ai.summary}</p> : null}
          {ai.suggestions.length ? (
            <ul className="divide-y divide-line border-t border-line">
              {ai.suggestions.map((s, i) => {
                const based = facts.filter((f) => s.basedOn.includes(f.id))
                return (
                  <li key={i} className="flex items-start gap-3 px-4 py-3">
                    <Lightbulb className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-fg">{s.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{s.detail}</p>
                      {based.length ? (
                        <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-2xs text-fg-subtle">
                          Based on
                          {based.map((f) => (
                            <Badge key={f.id} className="h-auto min-h-5 whitespace-normal py-0.5 text-2xs font-normal">
                              {f.title}
                            </Badge>
                          ))}
                        </p>
                      ) : null}
                    </div>
                    {s.href ? (
                      <Link href={s.href} className={buttonClass('ghost', 'sm', 'shrink-0')}>
                        Open
                      </Link>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
          {ai.model ? <p className="border-t border-line px-4 py-2 text-2xs text-fg-subtle">Written by {ai.model}. Figures are checked against your records.</p> : null}
        </div>
      )}
    </Panel>
  )
}
