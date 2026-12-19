'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Cpu } from 'lucide-react'
import type { AiModelInfo, AiProvider, AiProviderInfo, AiUsageReport, SupportSettings } from '@nexora/shared'
import { SupportSettings as SupportSettingsSchema, aiModel, integrationDef } from '@nexora/shared'
import { Badge, Button, EmptyState, Field, Input, Panel, PanelHeader, Select, Skeleton, Stat, Switch, TD, TH, THead, TR, Table, buttonClass, cn } from '@nexora/ui'
import { ChartFrame } from '@/components/charts'
import { ErrorState } from '@/components/common'
import { BrandLogo } from '@/features/integrations/BrandLogo'
import { RangePicker, initialRange, type RangeValue } from '@/components/RangePicker'
import { SaveBar, SettingsSection } from '@/components/SettingsSection'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'

const usdFine = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 })
const usd2 = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
/** Single requests cost fractions of a cent; totals read better with two decimals. */
const usd = (n: number | null) => (n === null ? '—' : n !== 0 && Math.abs(n) < 1 ? usdFine.format(n) : usd2.format(n))

const price = (m: AiModelInfo) => (m.inputUsd === null || m.outputUsd === null ? 'price not known' : `${usd(m.inputUsd)} in, ${usd(m.outputUsd)} out per million tokens`)

/* -------------------------------------------------------------- providers ---- */

const CUSTOM = '__custom'

function ModelField({ id, label, hint, value, models, onChange }: { id: string; label: string; hint: string; value: string; models: AiModelInfo[]; onChange: (m: string) => void }) {
  const known = models.find((m) => m.id === value)
  const [typing, setTyping] = useState(false)
  const custom = typing || !known
  return (
    <Field label={label} htmlFor={id} hint={custom ? 'Type the exact name your provider uses. NEXORA may not know its price.' : `${known.note ? `${known.note} ` : ''}Costs ${price(known)}.`}>
      <div className="flex flex-col gap-2">
        <Select id={id} value={custom ? CUSTOM : value} onChange={(e) => (e.target.value === CUSTOM ? setTyping(true) : (setTyping(false), onChange(e.target.value)))}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
          <option value={CUSTOM}>Another model…</option>
        </Select>
        {custom ? <Input value={value} onChange={(e) => onChange(e.target.value.trim())} aria-label={`${label}: model name`} spellCheck={false} className="font-mono text-xs" /> : <p className="text-xs text-fg-muted">{hint}</p>}
      </div>
    </Field>
  )
}

function ProviderPanel({ p, preferred, onPrefer, busy }: { p: AiProviderInfo; preferred: boolean; onPrefer: () => void; busy: boolean }) {
  const [model, setModel] = useState(p.model)
  const [analysis, setAnalysis] = useState(p.analysisModel)
  const save = useApiMutation('ai.setModel', { invalidates: ['ai.providers', 'integrations.list'], success: 'Models saved' })
  const on = p.status === 'connected' && p.enabled
  const dirty = model !== p.model || analysis !== p.analysisModel
  return (
    <div className={cn('rounded-xl border bg-surface shadow-sm', on ? 'border-[color-mix(in_oklab,var(--success)_38%,var(--line))]' : p.status === 'error' ? 'border-[color-mix(in_oklab,var(--danger)_38%,var(--line))]' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <BrandLogo kind={p.kind} />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-[13px] font-semibold">
            {p.name}
            {preferred ? <Badge tone="info">Preferred</Badge> : null}
            {on ? <Badge tone="success" dot>Ready</Badge> : p.status === 'connected' ? <Badge dot>Switched off</Badge> : p.status === 'error' ? <Badge tone="danger" dot>Problem</Badge> : <Badge>Not connected</Badge>}
          </p>
          {p.lastError ? <p className="mt-0.5 text-xs text-danger">{p.lastError}</p> : null}
        </div>
        {on && !preferred ? (
          <Button size="sm" onClick={onPrefer} loading={busy}>
            Use this one
          </Button>
        ) : null}
        <Link href={`/settings/integrations/?connect=${p.kind}`} className={buttonClass(on ? 'ghost' : 'secondary', 'sm')}>
          {p.status === 'disconnected' ? 'Add key' : 'Manage key'}
        </Link>
      </div>
      {p.status !== 'disconnected' ? (
        <>
          <div className="grid gap-5 border-t border-line p-4 sm:grid-cols-2">
            <ModelField id={`${p.kind}-reply`} label="For customer replies and ad text" hint="A fast, cheaper model is usually enough." value={model} models={p.models} onChange={setModel} />
            <ModelField id={`${p.kind}-analysis`} label="For the assistant, insights and reports" hint="A stronger model explains figures better." value={analysis} models={p.models} onChange={setAnalysis} />
          </div>
          {dirty ? (
            <div className="flex justify-end gap-2 rounded-b-xl border-t border-line bg-subtle px-4 py-3">
              <Button variant="ghost" onClick={() => (setModel(p.model), setAnalysis(p.analysisModel))}>
                Discard
              </Button>
              <Button variant="primary" loading={save.isPending} disabled={!model || !analysis} onClick={() => save.mutate({ kind: p.kind, model, analysisModel: analysis })}>
                Save models
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function Providers({ settings }: { settings: SupportSettings }) {
  const q = useApi('ai.providers', {})
  const save = useApiMutation('ai.updateSettings', { invalidates: ['ai.settings', 'ai.providers'], success: 'Saved' })
  const list = q.data?.providers ?? []
  const ready = list.filter((p) => p.status === 'connected' && p.enabled)
  const set = (provider: Partial<SupportSettings['provider']>) => save.mutate({ ...settings, provider: { ...settings.provider, ...provider } })
  return (
    <SettingsSection title="AI providers" description={<>Connect one or more, and switch at any time. Keys stay encrypted on your server.{q.data ? <span className="mt-2 block text-xs text-fg-subtle">Prices checked on {q.data.pricesCheckedOn}. Your provider’s bill is what counts.</span> : null}</>}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : (
        <div className="flex flex-col gap-3">
          {list.map((p) => (
            <ProviderPanel key={`${p.kind}:${p.model}:${p.analysisModel}`} p={p} preferred={settings.provider.primary === p.kind} busy={save.isPending} onPrefer={() => set({ primary: p.kind })} />
          ))}
          <label className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3">
            <span>
              <span className="block text-[13px] font-medium">Use another provider when the preferred one fails</span>
              <span className="block text-xs text-fg-muted">{ready.length < 2 ? 'Needs at least two providers connected.' : 'Your customers’ questions then go to another company, and its prices apply.'}</span>
            </span>
            <Switch checked={settings.provider.fallback} disabled={save.isPending || (ready.length < 2 && !settings.provider.fallback)} onCheckedChange={(fallback) => set({ fallback })} label="Use another provider when the preferred one fails" />
          </label>
        </div>
      )}
    </SettingsSection>
  )
}

/* ----------------------------------------------------------------- limits ---- */

function Limits({ settings }: { settings: SupportSettings }) {
  const [requests, setRequests] = useState(String(settings.limits.requestsPerDay))
  const [budget, setBudget] = useState(settings.limits.monthlyBudgetUsd === null ? '' : String(settings.limits.monthlyBudgetUsd))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const save = useApiMutation('ai.updateSettings', { invalidates: ['ai.settings', 'ai.usage'], success: 'Limits saved' })
  const limits = { ...settings.limits, requestsPerDay: Number(requests), monthlyBudgetUsd: budget === '' ? null : Number(budget) }
  const dirty = JSON.stringify(limits) !== JSON.stringify(settings.limits)
  return (
    <SettingsSection title="Limits" description="AI stops when a limit is reached. Customers are then passed to you, and nothing else is lost.">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="AI requests per day" htmlFor="req" error={errors['limits.requestsPerDay']} hint="Every question, reply, report or test counts as one or more.">
          <Input id="req" type="number" min={1} max={50000} value={requests} onChange={(e) => setRequests(e.target.value)} />
        </Field>
        <Field label="Cost per month, in US dollars" htmlFor="budget" optional error={errors['limits.monthlyBudgetUsd']} hint="Estimated from the price list. Empty means no limit.">
          <Input id="budget" type="number" min={0.1} step="any" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="No limit" />
        </Field>
      </div>
      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        onDiscard={() => (setRequests(String(settings.limits.requestsPerDay)), setBudget(settings.limits.monthlyBudgetUsd === null ? '' : String(settings.limits.monthlyBudgetUsd)), setErrors({}))}
        onSave={() => {
          const r = SupportSettingsSchema.safeParse({ ...settings, limits })
          if (!r.success) return setErrors(Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), 'Enter a number in the allowed range'])))
          setErrors({})
          save.mutate(r.data)
        }}
      />
    </SettingsSection>
  )
}

/* ------------------------------------------------------------------ usage ---- */

function Meter({ label, used, limit, show }: { label: string; used: number; limit: number | null; show: (n: number) => string }) {
  const part = limit ? Math.min(100, (used / limit) * 100) : 0
  return (
    <div className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="text-fg-muted">{label}</span>
        <span className="tabular-nums">
          <span className="font-semibold">{show(used)}</span> <span className="text-fg-subtle">{limit === null ? 'no limit' : `of ${show(limit)}`}</span>
        </span>
      </div>
      {limit !== null ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)}>
          <div className={cn('h-full rounded-full', part >= 100 ? 'bg-danger' : part >= 80 ? 'bg-warning' : 'bg-success')} style={{ width: `${part}%` }} />
        </div>
      ) : null}
    </div>
  )
}

function UsageTable({ title, rows }: { title: string; rows: AiUsageReport['byModel'] }) {
  const fmt = useFormat()
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title={title} />
      <div className="border-t border-line">
        <Table>
          <THead>
            <tr>
              <TH />
              <TH align="right">Requests</TH>
              <TH align="right">Tokens</TH>
              <TH align="right">Cost</TH>
            </tr>
          </THead>
          <tbody>
            {rows.map((r) => (
              <TR key={r.key}>
                <TD className="max-w-48 truncate text-fg">{r.label}</TD>
                <TD align="right">{fmt.number(r.requests)}</TD>
                <TD align="right">{fmt.number(r.tokens, { compact: true })}</TD>
                <TD align="right">{usd(r.costUsd)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      </div>
    </Panel>
  )
}

const PURPOSE: Record<string, string> = { support_reply: 'Customer reply', support_test: 'Test question', assistant: 'Your assistant', insights: 'Insights', report: 'Report', ad_copy: 'Ad text', address: 'Reading an address', check: 'Connection check' }
const PROVIDER = (k: AiProvider) => integrationDef(k).name

function Usage() {
  const fmt = useFormat()
  const [range, setRange] = useState<RangeValue>(() => initialRange('30d'))
  const q = useApi('ai.usage', { range: range.range })
  const r = q.data
  return (
    <section className="pt-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Usage and cost</h2>
          <p className="mt-1 text-[13px] text-fg-muted">Costs are estimates in US dollars, from the tokens your provider reported.</p>
        </div>
        <RangePicker value={range} onChange={setRange} />
      </div>
      {q.isError && !r ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !r ? (
        <Skeleton className="mt-4 h-72 rounded-xl" />
      ) : (
        <div className={cn('mt-4 space-y-4 transition-opacity', q.isPlaceholderData && 'opacity-60')}>
          <Panel className="grid divide-y divide-line sm:grid-cols-2 sm:divide-x sm:divide-y-0">
            <Meter label="Requests today" used={r.limits.requestsToday} limit={r.limits.requestsPerDay} show={(n) => fmt.number(n)} />
            <Meter label="Estimated cost this month" used={r.limits.spentThisMonthUsd} limit={r.limits.monthlyBudgetUsd} show={usd} />
          </Panel>
          {r.totals.requests ? (
            <>
              <Panel className="grid grid-cols-2 gap-px overflow-hidden bg-line lg:grid-cols-4 [&>*]:bg-surface">
                <Stat label="Estimated cost" value={usd(r.totals.costUsd)} hint={r.totals.unpriced ? `Without ${fmt.number(r.totals.unpriced)} requests to models without a known price` : 'In the chosen period'} />
                <Stat label="Requests" value={fmt.number(r.totals.requests)} hint={r.totals.failed ? `${fmt.number(r.totals.failed)} failed` : 'None failed'} />
                <Stat label="Tokens read" value={fmt.number(r.totals.inputTokens, { compact: true })} hint="Questions, facts and rules" />
                <Stat label="Tokens written" value={fmt.number(r.totals.outputTokens, { compact: true })} hint="Answers, including thinking" />
              </Panel>
              <div className="grid gap-4 xl:grid-cols-2">
                <ChartFrame title="Estimated cost" description="Per day, in US dollars" data={r.series} x="date" series={[{ key: 'costUsd', label: 'Cost', slot: 1 }]} formatValue={usd} formatX={(d) => fmt.day(d)} height={200} />
                <ChartFrame title="Requests" description="Per day, failed ones included" data={r.series} x="date" series={[{ key: 'requests', label: 'Requests', slot: 1 }]} formatValue={(n) => fmt.number(n)} formatX={(d) => fmt.day(d)} height={200} />
              </div>
              <div className="grid items-start gap-4 xl:grid-cols-2">
                <UsageTable title="What it was used for" rows={r.byPurpose} />
                <UsageTable title="By model" rows={r.byModel} />
              </div>
              <Panel className="overflow-hidden">
                <PanelHeader title="Latest requests" description="What was asked and answered isn’t kept in this list." />
                {/* Focusable, so the list can be scrolled from the keyboard. */}
                <div className="max-h-[420px] overflow-auto border-t border-line" tabIndex={0} role="region" aria-label="Latest requests">
                  <Table className="overflow-x-visible">
                    <THead>
                      <tr>
                        <TH>Time</TH>
                        <TH>For</TH>
                        <TH>Model</TH>
                        <TH align="right">Tokens</TH>
                        <TH align="right">Cost</TH>
                        <TH align="right">Took</TH>
                        <TH>Result</TH>
                      </tr>
                    </THead>
                    <tbody>
                      {r.recent.map((l) => (
                        <TR key={l.id}>
                          <TD>{fmt.dateTime(l.at)}</TD>
                          <TD className="text-fg">{PURPOSE[l.purpose] ?? l.purpose}</TD>
                          <TD>
                            {PROVIDER(l.provider)} · {aiModel(l.model)?.label ?? l.model}
                            {l.fallback ? <Badge className="ml-2">Backup</Badge> : null}
                          </TD>
                          <TD align="right">{fmt.number(l.inputTokens + l.outputTokens)}</TD>
                          <TD align="right">{usd(l.costUsd)}</TD>
                          <TD align="right">{(l.latencyMs / 1000).toFixed(1)} s</TD>
                          <TD className="max-w-72 truncate">{l.ok ? 'OK' : <span className="text-danger" title={l.error ?? undefined}>{l.error ?? 'Failed'}</span>}</TD>
                        </TR>
                      ))}
                    </tbody>
                  </Table>
                </div>
              </Panel>
            </>
          ) : (
            <Panel>
              <EmptyState compact icon={<Cpu />} title="AI wasn’t used in this period" description="Every request is listed here with its tokens and estimated cost." />
            </Panel>
          )}
        </div>
      )}
    </section>
  )
}

export default function AiSettingsPage() {
  const q = useApi('ai.settings', {})
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />
  return (
    <>
      <Providers settings={q.data} />
      <Limits key={JSON.stringify(q.data.limits)} settings={q.data} />
      <Usage />
    </>
  )
}
