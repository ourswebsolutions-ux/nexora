'use client'

import { ChevronLeft, ChevronRight, History } from 'lucide-react'
import { AUTOMATIONS } from '@nexora/shared'
import { Button, EmptyState, Panel, Segmented, Select, Skeleton, TD, TH, THead, TR, Table } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { useApi } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { useUrlState } from '@/lib/url-state'
import { NextStep, RUN_STATUS, RunActions } from './shared'

const SIZE = 30
const EMPTY = { all: 'Automation activity will appear here.', failed: 'No failures.', scheduled: 'Nothing is planned for later.' }

export function RunHistory() {
  const fmt = useFormat()
  const url = useUrlState()
  const s = url.get('status')
  const status = s === 'failed' || s === 'scheduled' ? s : 'all'
  const key = url.get('key')
  const page = Math.max(1, Number(url.get('page')) || 1)
  const workflows = useApi('workflows.list', {})
  const q = useApi('automations.runs', { status, key, page, pageSize: SIZE }, { refetchInterval: 30_000 })
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / SIZE)) : 1
  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <Segmented
          size="sm"
          label="Show"
          value={status}
          onChange={(v) => url.set({ status: v === 'all' ? null : v, page: null })}
          options={[
            { value: 'all', label: 'Everything' },
            { value: 'failed', label: 'Failed' },
            { value: 'scheduled', label: 'Planned' }
          ]}
        />
        <Select value={key ?? ''} onChange={(e) => url.set({ key: e.target.value || null, page: null })} className="w-64" aria-label="Automation">
          <option value="">All automations and workflows</option>
          {workflows.data?.length ? (
            <optgroup label="Your workflows">
              {workflows.data.map((w) => (
                <option key={w.id} value={`workflow:${w.id}`}>
                  {w.name}
                </option>
              ))}
            </optgroup>
          ) : null}
          <optgroup label="Automations">
            {AUTOMATIONS.map((a) => (
              <option key={a.key} value={a.key}>
                {a.title}
              </option>
            ))}
          </optgroup>
        </Select>
      </div>
      {q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="m-4 h-64" />
      ) : q.data.items.length === 0 ? (
        <EmptyState compact icon={<History />} title="Nothing here" description={EMPTY[status]} />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH className="sm:w-28">Result</TH>
              <TH>What happened</TH>
              <TH className="max-md:hidden">Automation</TH>
              <TH align="right" className="max-sm:hidden">When</TH>
              <TH align="right" className="relative">
                <span className="sr-only">Actions</span>
              </TH>
            </tr>
          </THead>
          <tbody>
            {q.data.items.map((r) => (
              <TR key={r.id}>
                <TD className="relative">
                  <span className="inline-flex items-center gap-1.5 text-fg-muted">
                    {RUN_STATUS[r.status].icon}
                    <span className="max-sm:sr-only">{RUN_STATUS[r.status].label}</span>
                  </span>
                </TD>
                <TD className="whitespace-normal py-2.5 sm:min-w-56">
                  <p className="text-fg">{r.summary || r.title}</p>
                  {r.detail ? <p className="text-xs text-fg-muted">{r.detail}</p> : null}
                  <NextStep run={r} />
                  <p className="text-xs text-fg-subtle sm:hidden">{fmt.dateTime(r.at)}</p>
                </TD>
                <TD className="text-fg-muted max-md:hidden">{r.title}</TD>
                <TD align="right" className="text-fg-muted max-sm:hidden">
                  {fmt.dateTime(r.at)}
                </TD>
                <TD align="right">
                  <RunActions run={r} />
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {q.data && q.data.total > SIZE ? (
        <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs text-fg-muted">
          <span>
            Page {page} of {pages}
          </span>
          <div className="flex gap-1">
            <Button size="icon-sm" variant="ghost" disabled={page <= 1} onClick={() => url.set({ page: page > 2 ? String(page - 1) : null })} aria-label="Previous page">
              <ChevronLeft />
            </Button>
            <Button size="icon-sm" variant="ghost" disabled={page >= pages} onClick={() => url.set({ page: String(page + 1) })} aria-label="Next page">
              <ChevronRight />
            </Button>
          </div>
        </div>
      ) : null}
    </Panel>
  )
}
