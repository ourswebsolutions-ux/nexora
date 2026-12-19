'use client'

import { Suspense } from 'react'
import { ChevronRight } from 'lucide-react'
import { INTEGRATIONS, IntegrationKind, integrationDef, type Integration, type IntegrationCategory } from '@nexora/shared'
import { Segmented, Skeleton, buttonClass, cn } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { BaileysSheet } from '@/features/integrations/BaileysSheet'
import { BrandLogo } from '@/features/integrations/BrandLogo'
import { IntegrationSheet, statusBadge } from '@/features/integrations/IntegrationSheet'
import { WhatsAppRouting } from '@/features/integrations/WhatsAppRouting'
import { useApi } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { useUrlState } from '@/lib/url-state'

const ORDER: IntegrationCategory[] = ['commerce', 'advertising', 'messaging', 'ai']
type Filter = 'all' | IntegrationCategory
const FILTERS: Filter[] = ['all', ...ORDER]
const FILTER_LABEL: Record<Filter, string> = { all: 'All', commerce: 'Store', advertising: 'Ads', messaging: 'Messaging', ai: 'AI' }

function IntegrationCard({ integration: i, onOpen }: { integration: Integration; onOpen: () => void }) {
  const fmt = useFormat()
  const d = integrationDef(i.kind)
  const linked = i.status === 'connected' || i.status === 'unverified'
  const healthy = i.status === 'connected' && i.enabled
  // One quiet line, only when there is something to say: a problem, or which account is linked.
  const detail = i.lastError ?? (linked ? [i.account, i.lastSyncAt ? `checked ${fmt.relative(i.lastSyncAt)}` : null].filter(Boolean).join(' · ') : '')
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group flex min-h-16 w-full items-center gap-3 rounded-xl border bg-surface px-3.5 py-3 text-left transition-[border-color,background-color] duration-150 hover:bg-subtle',
        healthy ? 'border-[color-mix(in_oklab,var(--success)_38%,var(--line))]' : i.status === 'error' ? 'border-[color-mix(in_oklab,var(--danger)_38%,var(--line))]' : 'border-line hover:border-line-strong'
      )}
    >
      <BrandLogo kind={i.kind} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-fg">{d.name}</span>
        {detail ? <span className={cn('mt-0.5 block truncate text-xs', i.lastError ? 'text-danger' : 'text-fg-muted')}>{detail}</span> : null}
      </span>
      {healthy ? (
        <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-success">
          <span className="size-1.5 rounded-full bg-current" aria-hidden />
          Connected
        </span>
      ) : linked || i.status === 'error' || i.status === 'connecting' ? (
        <span className="shrink-0">{statusBadge(i)}</span>
      ) : (
        <span className={buttonClass('secondary', 'sm', 'shrink-0 group-hover:border-line-strong')}>Connect</span>
      )}
      <ChevronRight className="size-4 shrink-0 text-fg-subtle transition-colors group-hover:text-fg-muted" aria-hidden />
    </button>
  )
}

function IntegrationsView() {
  const url = useUrlState()
  const q = useApi('integrations.list', {})
  const parsed = IntegrationKind.safeParse(url.get('connect'))
  const openKind = parsed.success ? parsed.data : null
  const open = (kind: IntegrationKind | null) => url.set({ connect: kind })
  const raw = url.get('show')
  const filter: Filter = FILTERS.includes(raw as Filter) ? (raw as Filter) : 'all'

  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />
  const byKind = new Map(q.data.map((i) => [i.kind, i]))
  const connectedCount = q.data.filter((i) => i.status === 'connected').length
  const inCategory = (cat: IntegrationCategory) => INTEGRATIONS.filter((d) => d.category === cat).flatMap((d) => byKind.get(d.kind) ?? [])
  const shown = (filter === 'all' ? ORDER : [filter]).flatMap((cat) => inCategory(cat))

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="-mx-1 max-w-full overflow-x-auto px-1">
          <Segmented
            label="Show"
            value={filter}
            onChange={(v) => url.set({ show: v === 'all' ? null : v })}
            options={FILTERS.map((f) => ({ value: f, label: FILTER_LABEL[f], count: f === 'all' ? q.data.length : inCategory(f).length }))}
          />
        </div>
        <p className="flex items-center gap-2 text-[13px] text-fg-muted">
          Connected
          <span className="grid h-5 min-w-5 place-items-center rounded-md bg-muted px-1.5 text-xs font-medium tabular-nums text-fg">{connectedCount}</span>
          <span className="text-fg-subtle">· all optional</span>
        </p>
      </div>

      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((i) => (
          <li key={i.kind}>
            <IntegrationCard integration={i} onOpen={() => open(i.kind)} />
          </li>
        ))}
      </ul>

      {filter === 'all' || filter === 'messaging' ? <WhatsAppRouting /> : null}

      {openKind === 'wa_baileys' ? (
        <BaileysSheet open onClose={() => open(null)} />
      ) : openKind ? (
        <IntegrationSheet key={openKind} integration={byKind.get(openKind) ?? null} onClose={() => open(null)} />
      ) : null}
    </div>
  )
}

export default function IntegrationsPage() {
  return (
    <Suspense>
      <IntegrationsView />
    </Suspense>
  )
}
