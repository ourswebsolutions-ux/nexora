'use client'

import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Ban, Check, ImagePlus, Lightbulb, Megaphone, Pause, Pencil, Plus, TrendingDown, TrendingUp, Users } from 'lucide-react'
import type { Campaign, CampaignStatus, Recommendation, SpendGuard } from '@nexora/shared'
import { Badge, Button, EmptyState, PageHeader, Panel, PanelHeader, Segmented, Skeleton, Stat, Switch, TD, TH, THead, TR, Table, Tooltip, buttonClass, cn, type Tone } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'
import { ChartFrame } from '@/components/charts'
import { ConnectPrompt, ErrorState, useConnected } from '@/components/common'
import { RangePicker, initialRange, type RangeValue } from '@/components/RangePicker'
import { EditCampaignDialog } from '@/features/ads/EditCampaign'
import { SpendLimits } from '@/features/ads/SpendLimits'
import { BrandLogo } from '@/features/integrations/BrandLogo'
import { isAvailable } from '@/lib/api/client'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { useUrlState } from '@/lib/url-state'

const STATUS: Record<CampaignStatus, { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'success' },
  paused: { label: 'Paused', tone: 'neutral' },
  in_review: { label: 'In review', tone: 'info' },
  draft: { label: 'Draft', tone: 'neutral' },
  ended: { label: 'Ended', tone: 'neutral' },
  error: { label: 'Problem', tone: 'danger' }
}

const REC_ICON: Record<Recommendation['kind'], React.ReactNode> = {
  pause: <Pause />,
  increase_budget: <TrendingUp />,
  decrease_budget: <TrendingDown />,
  new_creative: <ImagePlus />,
  audience: <Users />
}

const INV = ['ads.overview', 'ads.campaigns', 'ads.recommendations', 'dashboard.summary', 'dashboard.activity'] as const

function Suggestions() {
  const fmt = useFormat()
  const q = useApi('ads.recommendations', {})
  const decide = useApiMutation('ads.decide', {
    invalidates: [...INV],
    success: (r) => (r.status === 'executed' ? 'Done. Meta confirmed the change.' : r.status === 'rejected' ? 'Suggestion dismissed' : null),
    onSuccess: (r) => r.status === 'blocked' && toast.error(r.blockedReason ?? 'Your limits stopped this change.')
  })
  const open = (q.data ?? []).filter((r) => r.status === 'pending' || r.status === 'blocked')
  return (
    <Panel>
      <PanelHeader title="Suggestions" description="Nothing changes without your approval." />
      {!q.data ? (
        <div className="space-y-2 px-4 pb-4">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : open.length ? (
        <ul className="divide-y divide-line border-t border-line">
          {open.map((r) => (
            <li key={r.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
              <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg [&_svg]:size-4', r.status === 'blocked' ? 'bg-warning-soft text-warning' : 'bg-accent-soft text-accent')} aria-hidden>
                {REC_ICON[r.kind]}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-fg">
                  {r.title}
                  {r.change?.from != null && r.change.to != null ? (
                    <span className="ml-1.5 font-normal tabular-nums text-fg-muted">
                      {fmt.money(r.change.from, { cents: false })} → {fmt.money(r.change.to, { cents: false })} a day
                    </span>
                  ) : null}
                </p>
                <p className="text-xs text-fg-muted">{r.reason}</p>
                {r.status === 'blocked' && r.blockedReason ? (
                  <p className="mt-1 flex items-center gap-1 text-xs text-warning">
                    <Ban className="size-3" aria-hidden /> Not applied: {r.blockedReason}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: r.id, decision: 'reject' })} disabled={decide.isPending}>
                  Dismiss
                </Button>
                <Button size="sm" variant={r.status === 'pending' ? 'primary' : 'secondary'} onClick={() => decide.mutate({ id: r.id, decision: 'approve' })} loading={decide.isPending && decide.variables?.id === r.id && decide.variables.decision === 'approve'}>
                  <Check />
                  {r.status === 'pending' ? 'Approve' : 'Try again'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex items-center gap-2 border-t border-line px-4 py-3.5 text-[13px] text-fg-muted">
          <Lightbulb className="size-4 text-fg-subtle" aria-hidden /> No suggestions right now.
        </p>
      )}
    </Panel>
  )
}

function CampaignTable({ rows, guard }: { rows: Campaign[]; guard: SpendGuard | undefined }) {
  const fmt = useFormat()
  const toggle = useApiMutation('ads.setCampaignStatus', { invalidates: [...INV], success: (o) => o.message })
  const [editing, setEditing] = useState<Campaign | null>(null)
  if (!rows.length) {
    return (
      <EmptyState
        compact
        icon={<Megaphone />}
        title="No campaigns yet"
        description="Create your first ad from a product photo or video in a few steps. Campaigns already in your Meta ad account appear here too."
        action={
          <Link href="/ads/new/" className={buttonClass('primary')}>
            Create an ad
          </Link>
        }
      />
    )
  }
  return (
    <>
    {editing ? <EditCampaignDialog campaign={editing} guard={guard} onClose={() => setEditing(null)} /> : null}
    <Table>
      <THead>
        <tr>
          <TH className="w-12">
            <span className="sr-only">On or off</span>
          </TH>
          <TH>Campaign</TH>
          <TH align="right">Budget / day</TH>
          <TH align="right">Spent</TH>
          <TH align="right">Sales</TH>
          <TH align="right">Return</TH>
          <TH align="right" className="max-md:hidden">
            Click rate
          </TH>
          <TH align="right" className="max-md:hidden">
            Cost per click
          </TH>
          <TH className="w-10">
            <span className="sr-only">Edit</span>
          </TH>
        </tr>
      </THead>
      <tbody>
        {rows.map((c) => {
          const switchable = c.status === 'active' || c.status === 'paused'
          const s = STATUS[c.status]
          return (
            <TR key={c.id}>
              <TD>
                <Tooltip content={switchable ? (c.status === 'active' ? 'Pause campaign' : 'Switch campaign on') : `${s.label} campaigns can’t be switched`}>
                  <span>
                    <Switch
                      size="sm"
                      checked={c.status === 'active'}
                      disabled={!switchable || (toggle.isPending && toggle.variables?.id === c.id)}
                      onCheckedChange={(on) => toggle.mutate({ id: c.id, status: on ? 'active' : 'paused' })}
                      label={`${c.name}: ${c.status === 'active' ? 'on' : 'off'}`}
                    />
                  </span>
                </Tooltip>
              </TD>
              <TD>
                <div className="flex items-center gap-2">
                  <span className="max-w-64 truncate font-medium text-fg">{c.name}</span>
                  {c.status !== 'active' ? <Badge tone={s.tone}>{s.label}</Badge> : null}
                </div>
                <div className="text-xs capitalize text-fg-subtle">{c.objective}</div>
                {c.statusDetail ? <div className={cn('mt-0.5 max-w-80 text-xs', c.status === 'error' ? 'text-danger' : 'text-fg-muted')}>{c.statusDetail}</div> : null}
              </TD>
              <TD align="right">
                {fmt.money(c.dailyBudget, { cents: false })}
                {c.budgetLevel === 'adset' ? <div className="text-xs text-fg-subtle">set per ad set</div> : null}
              </TD>
              <TD align="right">{fmt.money(c.spend)}</TD>
              <TD align="right">
                {fmt.money(c.revenue)}
                <div className="text-xs text-fg-subtle">{fmt.number(c.purchases)} orders</div>
              </TD>
              <TD align="right">
                <span className={cn('font-medium', c.roas !== null && c.roas < 1 ? 'text-danger' : c.roas !== null && c.roas >= 3 ? 'text-success' : 'text-fg')}>{fmt.ratio(c.roas)}</span>
              </TD>
              <TD align="right" className="max-md:hidden">
                {fmt.percent(c.ctr, 2)}
              </TD>
              <TD align="right" className="max-md:hidden">
                {fmt.money(c.cpc)}
              </TD>
              <TD>
                {c.status !== 'ended' ? (
                  <Button size="icon-sm" variant="ghost" onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>
                    <Pencil />
                  </Button>
                ) : null}
              </TD>
            </TR>
          )
        })}
      </tbody>
    </Table>
    </>
  )
}

type CampaignFilter = 'all' | 'active' | 'paused' | 'other'
const CAMPAIGN_FILTER_LABEL: Record<CampaignFilter, string> = { all: 'All', active: 'Active', paused: 'Paused', other: 'Other' }
const campaignGroup = (s: CampaignStatus): CampaignFilter => (s === 'active' || s === 'paused' ? s : 'other')

/** Campaigns with the Meta mark and a status filter; the filter appears once there is something to filter. */
function CampaignsPanel({ rows, guard }: { rows: Campaign[] | undefined; guard: SpendGuard | undefined }) {
  const url = useUrlState()
  const raw = url.get('campaigns')
  const filter: CampaignFilter = raw === 'active' || raw === 'paused' || raw === 'other' ? raw : 'all'
  const count = (f: CampaignFilter) => (rows ?? []).filter((c) => f === 'all' || campaignGroup(c.status) === f).length
  const options = (['all', 'active', 'paused', 'other'] as const).filter((f) => f === 'all' || f === filter || count(f) > 0)
  const shown = (rows ?? []).filter((c) => filter === 'all' || campaignGroup(c.status) === filter)
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        className="flex-wrap items-center pb-3"
        title={
          <span className="flex items-center gap-2">
            <BrandLogo kind="meta_ads" className="size-7 rounded-md [&_svg]:size-4" />
            Campaigns
          </span>
        }
        actions={rows && rows.length > 1 ? <Segmented label="Show campaigns" size="sm" value={filter} onChange={(v) => url.set({ campaigns: v === 'all' ? null : v })} options={options.map((f) => ({ value: f, label: CAMPAIGN_FILTER_LABEL[f], count: count(f) }))} /> : null}
      />
      <div className="border-t border-line">
        {!rows ? <Skeleton className="m-4 h-40" /> : rows.length && !shown.length ? <p className="px-4 py-6 text-center text-[13px] text-fg-muted">No {CAMPAIGN_FILTER_LABEL[filter].toLowerCase()} campaigns.</p> : <CampaignTable rows={shown} guard={guard} />}
      </div>
    </Panel>
  )
}

export default function AdsPage() {
  const fmt = useFormat()
  const connected = useConnected()
  const [range, setRange] = useState<RangeValue>(() => initialRange('30d'))
  const meta = connected.has('meta_ads')
  const overview = useApi('ads.overview', { range: range.range }, { enabled: meta })
  const campaigns = useApi('ads.campaigns', { range: range.range }, { enabled: meta })
  const o = overview.data

  return (
    <Page>
      <PageHeader
        title="Ads"
        actions={
          meta ? (
            <>
              <RangePicker value={range} onChange={setRange} />
              <Link href="/ads/new/" className={buttonClass('primary')}>
                <Plus />
                Create ad
              </Link>
            </>
          ) : null
        }
      />
      {connected.loading ? (
        <Skeleton className="mt-6 h-64 rounded-xl" />
      ) : !meta ? (
        <Panel className="mt-6">
          <ConnectPrompt kinds={['meta_ads']} description="Create ads from a product photo or video, see what each campaign earns, and get suggestions to improve them." />
        </Panel>
      ) : overview.isError && !o ? (
        <Panel className="mt-6">
          <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
        </Panel>
      ) : !o ? (
        <div className="mt-6 space-y-4">
          <Skeleton className="h-16 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <div className={cn('mt-6 space-y-4 transition-opacity', overview.isPlaceholderData && 'opacity-60')}>
          <SpendLimits guard={o.guard} spendToday={o.spendToday} spendThisMonth={o.spendThisMonth} />
          <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-4 [&>*]:bg-surface">
            <Stat label="Spent" value={fmt.money(o.spend, { compact: true })} hint={`${fmt.number(o.impressions, { compact: true })} views`} />
            <Stat label="Sales from ads" value={fmt.money(o.revenue, { compact: true })} hint={`${fmt.number(o.purchases)} orders, as reported by Meta`} />
            <Stat label="Return on ad spend" value={fmt.ratio(o.roas)} hint="Sales ÷ spend" />
            <Stat label="Clicks" value={fmt.number(o.clicks, { compact: true })} hint={`${fmt.percent(o.ctr, 2)} click rate · ${fmt.money(o.cpc)} each`} />
          </Panel>
          {/* Suggestions are written by the automation engine (Phase 4): never shown as sample data next to real campaigns. */}
          {isAvailable('ads.recommendations') ? <Suggestions /> : null}
          <ChartFrame
            title="Spend and sales from ads"
            description="Daily"
            data={o.series}
            x="date"
            kind="line"
            series={[
              { key: 'revenue', label: 'Sales from ads', slot: 1 },
              { key: 'spend', label: 'Spend', slot: 2 }
            ]}
            formatValue={(n) => fmt.money(n)}
            formatTick={(n) => fmt.money(n, { compact: true, cents: false })}
            formatX={(d) => fmt.day(d)}
          />
          <CampaignsPanel rows={campaigns.data} guard={o.guard} />
        </div>
      )}
    </Page>
  )
}
