'use client'

import { Suspense, useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, Clock, Download, FileSpreadsheet, FileText, Plus, Trash2 } from 'lucide-react'
import { ReportKind, type ReportListItem } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Menu, MenuContent, MenuItem, MenuTrigger, PageHeader, Panel, Skeleton, cn } from '@nexora/ui'
import { toast } from 'sonner'
import { Page } from '@/components/shell/AppShell'
import { ErrorState } from '@/components/common'
import { RangePicker, initialRange, type RangeValue } from '@/components/RangePicker'
import { REPORT_LABEL } from '@/features/analytics/labels'
import { ReportView } from '@/features/reports/ReportView'
import { call } from '@/lib/api/client'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { errorMessage } from '@/lib/api/types'
import { download } from '@/lib/download'
import { makeFormatters, useFormat } from '@/lib/format'
import { toDay } from '@/lib/range'
import { useUrlState } from '@/lib/url-state'

/** The period an owner usually wants for a kind of report: always whole days that are over. */
function usualRange(kind: ReportKind): RangeValue {
  const day = (n: number) => {
    const d = new Date()
    d.setDate(d.getDate() - n)
    return toDay(d)
  }
  if (kind === 'daily') return { preset: 'custom', range: { from: day(1), to: day(1) } }
  if (kind === 'weekly') return { preset: 'custom', range: { from: day(7), to: day(1) } }
  return initialRange('30d')
}

function NewReport({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const fmt = useFormat()
  const [kind, setKind] = useState<ReportKind>('weekly')
  const [range, setRange] = useState<RangeValue>(() => usualRange('weekly'))
  const make = useApiMutation('reports.generate', { invalidates: ['reports.list'], onSuccess: (r) => onMade(r.id) })
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && !make.isPending && onClose()}
      title="New report"
      description="A saved copy of your figures, with what stands out and suggestions from AI."
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={make.isPending}>
            Cancel
          </Button>
          <Button variant="primary" loading={make.isPending} onClick={() => make.mutate({ kind, range: range.range })}>
            Make report
          </Button>
        </>
      }
    >
      <div role="radiogroup" aria-label="Kind of report" className="grid gap-2 sm:grid-cols-2">
        {ReportKind.options.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={k === kind}
            onClick={() => (setKind(k), setRange(usualRange(k)))}
            className={cn('rounded-lg border px-3 py-2.5 text-left transition-colors', k === kind ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong')}
          >
            <span className="block text-[13px] font-medium text-fg">{REPORT_LABEL[k].name}</span>
            <span className="block text-xs text-fg-muted">{REPORT_LABEL[k].text}</span>
          </button>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px]">
        <span className="font-medium">Period</span>
        <RangePicker value={range} onChange={setRange} />
        <span className="text-xs text-fg-muted">Compared with the {range.range.from === range.range.to ? `day before ${fmt.day(range.range.from)}` : 'same number of days before'}</span>
      </div>
    </Dialog>
  )
}

function OpenReport({ id, onBack }: { id: string; onBack: () => void }) {
  const biz = useFormat()
  const q = useApi('reports.get', { id }, { placeholderData: undefined })
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const del = useApiMutation('reports.delete', { invalidates: ['reports.list'], success: 'Report deleted', onSuccess: onBack })
  const r = q.data
  const save = async (format: 'csv' | 'pdf') => {
    setBusy(true)
    try {
      download(await call('reports.export', { id, format }), `nexora-${r?.kind ?? 'report'}-${r?.range.from ?? ''}.${format}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 mb-2">
        <ArrowLeft />
        All reports
      </Button>
      {q.isError ? (
        <Panel>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Panel>
      ) : !r ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          <PageHeader
            title={r.title}
            description={`Made ${biz.dateTime(r.createdAt)}${r.createdBy === 'schedule' ? ' by an automation' : ''}. Figures stay as they were then.`}
            actions={
              <>
                <Button variant="ghost" onClick={() => setDeleting(true)}>
                  <Trash2 />
                  Delete
                </Button>
                <Menu>
                  <MenuTrigger asChild>
                    <Button loading={busy}>
                      {!busy ? <Download /> : null}
                      Download
                      <ChevronDown className="text-fg-subtle" />
                    </Button>
                  </MenuTrigger>
                  <MenuContent>
                    <MenuItem icon={<FileText />} onSelect={() => save('pdf')}>
                      Document (PDF)
                    </MenuItem>
                    <MenuItem icon={<FileSpreadsheet />} onSelect={() => save('csv')}>
                      Spreadsheet (CSV)
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </>
            }
          />
          <div className="mt-5">
            <ReportView r={r} fmt={r.currency === biz.currency ? biz : makeFormatters(r.currency)} />
          </div>
          <ConfirmDialog open={deleting} onOpenChange={setDeleting} title="Delete this report?" description="Your orders and figures stay. You can make the report again later." confirmLabel="Delete" tone="danger" loading={del.isPending} onConfirm={() => del.mutate({ id })} />
        </>
      )}
    </>
  )
}

function Row({ r, onOpen }: { r: ReportListItem; onOpen: () => void }) {
  const fmt = useFormat()
  return (
    <li>
      <button type="button" onClick={onOpen} className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-subtle">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-fg-muted">
          <FileText className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium text-fg">{r.title}</span>
          <span className="block text-xs text-fg-muted">Made {fmt.relative(r.createdAt)}</span>
        </span>
        {r.createdBy === 'schedule' ? (
          <Badge>
            <Clock className="size-3" aria-hidden />
            Automatic
          </Badge>
        ) : null}
        <ChevronRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />
      </button>
    </li>
  )
}

function ReportsView() {
  const url = useUrlState()
  const id = url.get('id')
  const [making, setMaking] = useState(false)
  const q = useApi('reports.list', {}, { enabled: !id })
  if (id) return <Page><OpenReport key={id} id={id} onBack={() => url.set({ id: null })} /></Page>
  const add = (
    <Button variant="primary" onClick={() => setMaking(true)}>
      <Plus />
      New report
    </Button>
  )
  return (
    <Page>
      <PageHeader title="Reports" actions={add} />
      <Panel className="mt-6 overflow-hidden">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : q.data.length ? (
          <ul className="divide-y divide-line">
            {q.data.map((r) => (
              <Row key={r.id} r={r} onOpen={() => url.set({ id: r.id })} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={<FileText />} title="No reports yet" description="Make one now, or switch on the daily, weekly or monthly report in Automations." action={add} />
        )}
      </Panel>
      {making ? <NewReport onClose={() => setMaking(false)} onMade={(made) => (setMaking(false), url.set({ id: made }))} /> : null}
    </Page>
  )
}

export default function ReportsPage() {
  return (
    <Suspense>
      <ReportsView />
    </Suspense>
  )
}
