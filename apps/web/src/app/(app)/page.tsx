'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CircleDashed,
  Info,
  Megaphone,
  MessageCircle,
  Package,
  ShoppingBag,
  Sparkles,
  Workflow
} from 'lucide-react'
import type { ActivityItem, DashboardSummary } from '@nexora/shared'
import { Badge, Delta, PageHeader, Panel, PanelHeader, Skeleton, Stat, Tooltip, buttonClass, cn } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'
import { ChartFrame } from '@/components/charts'
import { ConnectPrompt, ErrorState, useConnected } from '@/components/common'
import { WorkFlow } from '@/features/dashboard/WorkFlow'
import { RangePicker, initialRange, type RangeValue } from '@/components/RangePicker'
import { useApi } from '@/lib/api/hooks'
import { useAppearance } from '@/lib/appearance'
import { useFormat, type Formatters } from '@/lib/format'

function greeting(): string {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

function SetupChecklist() {
  const c = useConnected()
  if (c.loading) return null
  const steps = [
    { done: c.has('shopify'), title: 'Connect Shopify', text: 'Bring in orders, products and stock.', href: '/settings/integrations/?connect=shopify' },
    { done: c.any('wa_baileys', 'wa_cloud'), title: 'Connect WhatsApp', text: 'Confirm orders and answer customers.', href: '/settings/integrations/?connect=wa_baileys' },
    { done: c.has('meta_ads'), title: 'Connect Meta Ads', text: 'Track and improve your ads.', href: '/settings/integrations/?connect=meta_ads' },
    { done: c.any('openai', 'gemini', 'claude'), title: 'Add an AI provider', text: 'Let AI reply and write ad text.', href: '/settings/integrations/?connect=openai' }
  ]
  const done = steps.filter((s) => s.done).length
  if (done === steps.length) return null
  return (
    <Panel className="mt-6">
      <PanelHeader title="Finish setting up" description={`${done} of ${steps.length} done. Each step is optional — connect what you use.`} />
      <div className="grid gap-px overflow-hidden rounded-b-xl border-t border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((s) => (
          <Link key={s.title} href={s.href} className={cn('group flex items-start gap-3 bg-surface px-4 py-3.5 transition-colors hover:bg-subtle', s.done && 'pointer-events-none')}>
            {s.done ? <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-fg-subtle" aria-label="Not done" />}
            <span className="min-w-0">
              <span className={cn('block text-[13px] font-medium', s.done ? 'text-fg-muted line-through decoration-fg-subtle/50' : 'text-fg')}>{s.title}</span>
              <span className="block text-xs text-fg-muted">{s.text}</span>
            </span>
            {!s.done ? <ArrowRight className="ml-auto mt-0.5 size-4 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5" aria-hidden /> : null}
          </Link>
        ))}
      </div>
    </Panel>
  )
}

function KpiStrip({ s, fmt }: { s: DashboardSummary; fmt: Formatters }) {
  const { status, missing, notes } = s.profit.completeness
  const how = ['Net profit is what is left after refunds, tax, products, shipping, fees, ads and other expenses.', ...missing.map((m) => m.text), ...notes].join(' ')
  const shop = s.sources.shopify
  const meta = s.sources.meta
  const none = <span className="text-fg-subtle">—</span>
  return (
    <Panel className="mt-6 grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-3 lg:grid-cols-5 [&>*]:bg-surface">
      <Stat
        label="Sales"
        value={shop ? fmt.money(s.revenue.value, { compact: true }) : none}
        delta={shop ? <Delta value={s.revenue.value} previous={s.revenue.previous} /> : null}
        hint={shop ? 'Orders not cancelled' : <Link className="text-accent hover:underline" href="/settings/integrations/?connect=shopify">Connect Shopify</Link>}
      />
      <Stat
        label="Orders"
        value={shop ? fmt.number(s.orders.total.value) : none}
        delta={shop ? <Delta value={s.orders.total.value} previous={s.orders.total.previous} /> : null}
        hint={shop ? `${fmt.number(s.orders.confirmed)} confirmed · ${fmt.number(s.orders.pending)} waiting` : 'No store connected'}
      />
      <Stat
        label={
          <>
            Net profit
            <Tooltip content={how}>
              <button type="button" className="text-fg-subtle hover:text-fg" aria-label="How profit is calculated">
                <Info className="size-3.5" />
              </button>
            </Tooltip>
          </>
        }
        value={shop && s.profit.value !== null ? fmt.money(s.profit.value, { compact: true }) : none}
        delta={shop ? <Delta value={s.profit.value} previous={s.profit.previous} /> : null}
        hint={
          !shop ? (
            'Needs order data'
          ) : status === 'incomplete' ? (
            <Link className="text-accent hover:underline" href={missing.find((m) => m.href)?.href ?? '/analytics/?tab=costs'}>
              Costs are missing
            </Link>
          ) : status === 'estimated' ? (
            'With some assumptions'
          ) : (
            'All costs included'
          )
        }
      />
      <Stat
        label="Ad spend"
        value={meta && s.adSpend.value !== null ? fmt.money(s.adSpend.value, { compact: true }) : none}
        delta={meta ? <Delta value={s.adSpend.value} previous={s.adSpend.previous} invert /> : null}
        hint={meta ? `${s.activeCampaigns} active campaign${s.activeCampaigns === 1 ? '' : 's'}` : <Link className="text-accent hover:underline" href="/settings/integrations/?connect=meta_ads">Connect Meta Ads</Link>}
      />
      <Stat
        className="col-span-2 lg:col-span-1"
        label={
          <>
            Return on ad spend
            <Tooltip content="Sales from ads divided by what the ads cost, as reported by Meta. 3× means 3 back for every 1 spent.">
              <button type="button" className="text-fg-subtle hover:text-fg" aria-label="What return on ad spend means">
                <Info className="size-3.5" />
              </button>
            </Tooltip>
          </>
        }
        value={meta ? fmt.ratio(s.roas.value) : none}
        delta={meta ? <Delta value={s.roas.value} previous={s.roas.previous} /> : null}
        hint={meta ? 'From Meta-reported sales' : 'No ad account'}
      />
    </Panel>
  )
}

function Attention({ s }: { s: DashboardSummary }) {
  const fmt = useFormat()
  const items: { icon: React.ReactNode; text: string; href: string; tone: 'danger' | 'warning' | 'neutral' }[] = []
  if (s.support.needsHuman) items.push({ icon: <MessageCircle />, text: `${s.support.needsHuman} customer${s.support.needsHuman === 1 ? ' is' : 's are'} waiting for you`, href: '/inbox/?view=needs_human', tone: 'danger' })
  if (s.orders.pending) items.push({ icon: <ShoppingBag />, text: `${s.orders.pending} order${s.orders.pending === 1 ? '' : 's'} waiting for confirmation`, href: '/orders/?status=awaiting_reply', tone: 'neutral' })
  for (const a of s.inventoryAlerts.slice(0, 3)) items.push({ icon: <Package />, text: `${a.title}: ${fmt.number(a.available)} left`, href: '/analytics/?tab=products', tone: 'warning' })
  if (s.automations.failedToday) items.push({ icon: <AlertTriangle />, text: `${s.automations.failedToday} automation step${s.automations.failedToday === 1 ? '' : 's'} failed today`, href: '/automations/?tab=history&status=failed', tone: 'danger' })

  return (
    <Panel className="flex flex-col">
      <PanelHeader title="Needs your attention" />
      {items.length ? (
        <ul className="flex flex-col px-1.5 pb-1.5">
          {items.map((i) => (
            <li key={i.text}>
              <Link href={i.href} className="group flex items-center gap-3 rounded-lg px-2.5 py-2 text-[13px] transition-colors hover:bg-muted">
                <span className={cn('grid size-7 shrink-0 place-items-center rounded-lg [&_svg]:size-3.5', i.tone === 'danger' ? 'bg-danger-soft text-danger' : i.tone === 'warning' ? 'bg-warning-soft text-warning' : 'bg-muted text-fg-muted')} aria-hidden>
                  {i.icon}
                </span>
                <span className="min-w-0 flex-1 truncate text-fg">{i.text}</span>
                <ArrowRight className="size-3.5 shrink-0 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-2 px-4 pb-4 text-[13px] text-fg-muted">
          <Check className="size-4 text-success" aria-hidden /> Nothing needs you right now.
        </p>
      )}
      <div className="mt-auto grid grid-cols-3 border-t border-line text-center">
        {[
          ['WhatsApp', s.messages.whatsapp],
          ['Messenger', s.messages.messenger],
          ['Instagram', s.messages.instagram]
        ].map(([label, n]) => (
          <div key={label} className="px-2 py-3 [&:not(:first-child)]:border-l [&:not(:first-child)]:border-line">
            <p className="text-[15px] font-semibold tabular-nums">{fmt.number(n as number)}</p>
            <p className="text-2xs text-fg-subtle">{label} messages</p>
          </div>
        ))}
      </div>
    </Panel>
  )
}

const ACTIVITY_ICON: Record<ActivityItem['kind'], React.ReactNode> = {
  order: <ShoppingBag />,
  message: <MessageCircle />,
  ad: <Megaphone />,
  automation: <Workflow />,
  system: <Info />
}

function Activity() {
  const fmt = useFormat()
  const q = useApi('dashboard.activity', { limit: 12 }, { refetchInterval: 30_000 })
  return (
    <Panel>
      <PanelHeader
        title="Recent activity"
        actions={
          <Link href="/automations/?tab=history" className={buttonClass('ghost', 'sm')}>
            View history
          </Link>
        }
      />
      {q.isLoading ? (
        <div className="space-y-2 px-4 pb-4">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data?.length ? (
        <ul className="px-1.5 pb-1.5">
          {q.data.map((a) => {
            const row = (
              <>
                <span
                  className={cn(
                    'grid size-7 shrink-0 place-items-center rounded-lg [&_svg]:size-3.5',
                    a.tone === 'danger' ? 'bg-danger-soft text-danger' : a.tone === 'warning' ? 'bg-warning-soft text-warning' : a.tone === 'success' ? 'bg-success-soft text-success' : 'bg-muted text-fg-muted'
                  )}
                  aria-hidden
                >
                  {ACTIVITY_ICON[a.kind]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-fg">{a.title}</span>
                  {a.detail || a.amount != null ? <span className="block truncate text-xs text-fg-muted">{[a.amount != null ? fmt.money(a.amount, { cents: true }) : null, a.detail].filter(Boolean).join(' · ')}</span> : null}
                </span>
                <time className="shrink-0 text-xs text-fg-subtle" dateTime={a.at}>
                  {fmt.relative(a.at)}
                </time>
              </>
            )
            return (
              <li key={a.id}>
                {a.href ? (
                  <Link href={a.href} className="flex items-center gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted">
                    {row}
                  </Link>
                ) : (
                  <div className="flex items-center gap-3 px-2.5 py-2">{row}</div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="px-4 pb-4 text-[13px] text-fg-muted">Activity will appear here once orders and messages arrive.</p>
      )}
    </Panel>
  )
}

function AutomationHealth({ s }: { s: DashboardSummary }) {
  return (
    <Panel>
      <PanelHeader
        title="Automations"
        actions={
          <Link href="/automations/" className={buttonClass('ghost', 'sm')}>
            Manage
          </Link>
        }
      />
      <div className="flex items-center gap-3 px-4 pb-4">
        <span className="grid size-9 place-items-center rounded-lg bg-accent-soft text-accent">
          <Bot className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium">
            {s.automations.enabled} of {s.automations.total} switched on
          </p>
          <p className="text-xs text-fg-muted">
            {s.support.aiResolvedPct === null ? 'No AI replies in this period' : `AI handled ${Math.round(s.support.aiResolvedPct)}% of its conversations without you`}
          </p>
        </div>
        {s.automations.failedToday ? (
          <Badge tone="danger" dot>
            {s.automations.failedToday} failed today
          </Badge>
        ) : (
          <Badge tone="success" dot>
            Running
          </Badge>
        )}
      </div>
    </Panel>
  )
}

export default function DashboardPage() {
  const { prefs } = useAppearance()
  const fmt = useFormat()
  const [range, setRange] = useState<RangeValue>(() => initialRange(prefs.dashboardRange))
  const auth = useApi('auth.status', {})
  const q = useApi('dashboard.summary', { range: range.range }, { refetchInterval: 60_000 })
  const s = q.data
  const firstName = auth.data?.owner?.name.split(' ')[0]
  const series = useMemo(() => s?.series ?? [], [s])

  return (
    <Page>
      <PageHeader title={`${greeting()}${firstName ? `, ${firstName}` : ''}`} actions={
          <>
            <RangePicker value={range} onChange={setRange} />
            <Link href="/assistant/" className={buttonClass('secondary')}>
              <Sparkles className="text-accent" />
              Ask NEXORA
            </Link>
          </>
        }
      />
      <SetupChecklist />

      {q.isError && !s ? (
        <Panel className="mt-6">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Panel>
      ) : !s ? (
        <>
          <Skeleton className="mt-6 h-[92px] rounded-xl" />
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Skeleton className="h-[320px] rounded-xl lg:col-span-2" />
            <Skeleton className="h-[320px] rounded-xl" />
          </div>
        </>
      ) : (
        <div className={cn('transition-opacity', q.isPlaceholderData && 'opacity-60')}>
          <KpiStrip s={s} fmt={fmt} />
          <WorkFlow s={s} fmt={fmt} />
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
            <ChartFrame
              className="lg:col-span-2"
              title="Sales and ad spend"
              description="Daily, in your currency"
              data={series}
              x="date"
              series={[
                { key: 'revenue', label: 'Sales', slot: 1 },
                ...(s.sources.meta ? [{ key: 'adSpend' as const, label: 'Ad spend', slot: 2 as const }] : [])
              ]}
              formatValue={(n) => fmt.money(n)}
              formatTick={(n) => fmt.money(n, { compact: true, cents: false })}
              formatX={(d) => fmt.day(d)}
              height={250}
              empty={!s.sources.shopify ? <ConnectPrompt kinds={['shopify']} description="Your daily sales will appear here." /> : undefined}
            />
            <Attention s={s} />
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Activity />
            </div>
            <div className="flex flex-col gap-4">
              <AutomationHealth s={s} />
              {!s.sources.messaging ? (
                <Panel>
                  <ConnectPrompt compact kinds={['wa_baileys', 'wa_cloud']} title="Connect WhatsApp" description="Confirm orders and answer customers automatically." />
                </Panel>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </Page>
  )
}
