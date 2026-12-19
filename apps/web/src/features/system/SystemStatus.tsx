'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowLeftRight, Laptop, RefreshCw, Server } from 'lucide-react'
import type { CheckState, SystemStatus } from '@nexora/shared'
import { Button, Panel, PanelHeader, Skeleton, StatusDot, Switch, TD, TH, THead, TR, Table, type Tone } from '@nexora/ui'
import { ErrorState, Notice } from '@/components/common'
import { LOCAL_MODE_NOTE, SwitchServerDialog, VPS_MODE_NOTE } from '@/components/shell/Mode'
import { useApi } from '@/lib/api/hooks'
import { desktop, useDesktop, type DesktopInfo } from '@/lib/desktop'
import { useFormat } from '@/lib/format'

const QUEUE_LABEL: Record<string, string> = {
  messages: 'Customer messages',
  automations: 'Automations',
  shopify: 'Shopify',
  meta: 'Facebook & Instagram',
  ai: 'AI',
  reports: 'Reports',
  system: 'Housekeeping'
}

const STATE_TONE: Record<CheckState, Tone> = { ok: 'success', error: 'danger', none: 'neutral', unknown: 'neutral' }

export function uptime(startedAt: string | null, now: string | null): string {
  if (!startedAt || !now) return '—'
  const min = Math.max(0, Math.floor((Date.parse(now) - Date.parse(startedAt)) / 60_000))
  if (min < 1) return 'just started'
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 48) return `${h} h ${min % 60} min`
  return `${Math.floor(h / 24)} days`
}

export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`
}

function Row({ tone, title, children }: { tone: Tone; title: string; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <StatusDot tone={tone} className="mt-1.5" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-fg">{title}</p>
        <div className="mt-0.5 text-xs leading-relaxed text-fg-muted">{children}</div>
      </div>
    </li>
  )
}

/** Plain-language checks: what runs, what doesn't, and what to do about it. */
function Checks({ s }: { s: SystemStatus }) {
  const fmt = useFormat()
  const local = s.mode === 'local'
  // Measured against the server's check time, so the page renders the same for the same answer.
  const backupOld = s.backup && s.checkedAt ? Date.parse(s.checkedAt) - Date.parse(s.backup.at) > 36 * 3600_000 : false
  return (
    <Panel>
      <PanelHeader title="Checks" description={s.checkedAt ? `Checked ${fmt.relative(s.checkedAt)}.` : undefined} />
      <ul className="divide-y divide-line border-t border-line">
        <Row tone={s.database === 'ok' ? 'success' : 'danger'} title="Database">
          {s.database === 'ok' ? `Answering${s.databaseMs !== null ? ` in ${s.databaseMs} ms` : ''}. Your data is stored and safe.` : 'Not answering. Nothing can be saved until it is back; NEXORA retries by itself.'}
        </Row>
        <Row tone={s.worker.online ? 'success' : 'danger'} title="Automations and background work">
          {s.worker.online
            ? 'Running. Orders are checked, messages sent and reports written in the background.'
            : `Not running${s.worker.lastSeenAt ? ` since ${fmt.dateTime(s.worker.lastSeenAt)}` : ''}. Nothing is lost: planned work continues when it is back.${local ? ' On this computer it only runs while NEXORA is started.' : ' The server restarts it by itself; if this stays, see “If something is wrong” in the deployment guide.'}`}
        </Row>
        <Row tone={STATE_TONE[s.web.state]} title="Web app">
          {s.web.detail || '—'}
        </Row>
        <Row tone={STATE_TONE[s.webhooks.state]} title="Instant updates from Shopify and Meta (webhooks)">
          {s.webhooks.detail || '—'}
          {s.webhooks.address ? <span className="mt-0.5 block font-mono text-2xs text-fg-subtle">{s.webhooks.address}</span> : null}
        </Row>
        <Row tone={s.integrations.problems.length ? 'warning' : s.integrations.connected ? 'success' : 'neutral'} title="Connections">
          {s.integrations.problems.length ? (
            <>
              {s.integrations.problems.map((p) => (
                <span key={p.kind} className="block">
                  <span className="font-medium text-fg">{p.name}:</span> {p.error}
                </span>
              ))}
              <Link href="/settings/integrations/" className="mt-1 inline-block font-medium text-accent hover:underline">
                Open integrations
              </Link>
            </>
          ) : s.integrations.connected ? (
            `${s.integrations.connected} connected, all working.`
          ) : (
            <>
              Nothing connected yet.{' '}
              <Link href="/settings/integrations/" className="font-medium text-accent hover:underline">
                Connect your store
              </Link>
            </>
          )}
        </Row>
        <Row tone={!s.backup ? 'warning' : !s.backup.ok || backupOld ? 'danger' : 'success'} title="Backups">
          {!s.backup
            ? 'No backup has run here yet. The Docker setup makes one every day; a manual setup needs its own (see the deployment guide).'
            : s.backup.ok
              ? `Last backup ${fmt.dateTime(s.backup.at)} (${size(s.backup.bytes)}).${backupOld ? ' That is more than a day ago: check that the backup service runs.' : ''}${local ? ' It is made only while this computer is on.' : ''}`
              : `The last backup failed ${fmt.relative(s.backup.at)}: ${s.backup.detail}`}
        </Row>
      </ul>
    </Panel>
  )
}

function Queues({ s }: { s: SystemStatus }) {
  const fmt = useFormat()
  if (!s.queues.length) return null
  return (
    <Panel>
      <PanelHeader title="Work queue" description="Waiting for the background worker." />
      <Table>
        <THead>
          <TR>
            <TH>Kind</TH>
            <TH className="text-right">Waiting</TH>
            <TH className="text-right">Running</TH>
            <TH className="text-right">Gave up</TH>
          </TR>
        </THead>
        <tbody>
          {s.queues.map((q) => (
            <TR key={q.name}>
              <TD>{QUEUE_LABEL[q.name] ?? q.name}</TD>
              <TD className="text-right tabular-nums">{fmt.number(q.waiting)}</TD>
              <TD className="text-right tabular-nums">{fmt.number(q.running)}</TD>
              <TD className="text-right tabular-nums">{fmt.number(q.failed)}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </Panel>
  )
}

function DesktopPanel({ info }: { info: DesktopInfo }) {
  const [switching, setSwitching] = useState(false)
  const [tray, setTray] = useState(info.closeToTray)
  return (
    <Panel>
      <PanelHeader
        title="Desktop app"
        description={`NEXORA ${info.version} for ${info.os}.${info.updateReady ? ` Version ${info.updateReady} is downloaded and installs when you quit NEXORA.` : ''}`}
      />
      <dl className="divide-y divide-line border-t border-line text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <dt className="text-fg-muted">Connected to</dt>
          <dd className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs">{info.server}</span>
            <Button size="sm" onClick={() => setSwitching(true)}>
              <ArrowLeftRight aria-hidden />
              Switch…
            </Button>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-4 px-4 py-2.5">
          <dt>
            <span className="text-fg">Keep running when the window is closed</span>
            <span className="block text-xs text-fg-muted">Closing the window hides it next to the clock; notifications keep coming. Quit from there.</span>
          </dt>
          <dd>
            <Switch
              checked={tray}
              label="Keep running when the window is closed"
              onCheckedChange={(v) => {
                setTray(v)
                void desktop('desktop_set_close_to_tray', { enabled: v }).catch(() => setTray(!v))
              }}
            />
          </dd>
        </div>
      </dl>
      <SwitchServerDialog open={switching} onOpenChange={setSwitching} />
    </Panel>
  )
}

export function SystemStatusView() {
  const q = useApi('system.status', {}, { refetchInterval: 30_000 })
  const info = useDesktop()
  const fmt = useFormat()
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />
  const s = q.data
  if (!s)
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-20" />
        <Skeleton className="h-80" />
      </div>
    )
  const local = s.mode === 'local'
  return (
    <div className="flex flex-col gap-4">
      {q.error ? (
        <Notice tone="danger">
          NEXORA isn’t answering right now{local ? ': is it still started on this computer?' : '.'} The checks below are from {s.checkedAt ? fmt.relative(s.checkedAt) : 'earlier'}.
        </Notice>
      ) : null}
      <Panel className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3.5 sm:items-center">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-fg-muted" aria-hidden>
          {local ? <Laptop className="size-4.5" /> : <Server className="size-4.5" />}
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <p className="text-[13px] font-semibold text-fg">{local ? 'Running on this computer' : 'Running on your server'}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{local ? LOCAL_MODE_NOTE : VPS_MODE_NOTE}</p>
          <p className="mt-1 text-2xs text-fg-subtle">
            Version {s.version} · up {uptime(s.startedAt, s.checkedAt)}
          </p>
        </div>
        <Button size="sm" className="ml-13 sm:ml-0" loading={q.isFetching} onClick={() => void q.refetch()}>
          {!q.isFetching ? <RefreshCw aria-hidden /> : null}
          Check again
        </Button>
      </Panel>
      <Checks s={s} />
      <Queues s={s} />
      {info ? <DesktopPanel info={info} /> : null}
    </div>
  )
}
