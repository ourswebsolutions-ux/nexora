'use client'

import { useState } from 'react'
import Link from 'next/link'
import { FlaskConical, History, MoreHorizontal, Pause, Pencil, Play, Plug, Plus, Trash2, Workflow as WorkflowIcon } from 'lucide-react'
import { WORKFLOW_TEMPLATES, WorkflowInput, workflowMissing, type Workflow } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Panel, Skeleton, Switch } from '@nexora/ui'
import { ErrorState, useConnected } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { useUrlState } from '@/lib/url-state'
import { emptyDraft, namesOf, summarize } from './draft'
import { AUTOMATION_DATA, TestDialog } from './shared'
import { WorkflowBuilder } from './WorkflowBuilder'

const toDraft = (w: Workflow): WorkflowInput => WorkflowInput.parse(w)

function WorkflowRow({ w, onEdit }: { w: Workflow; onEdit: () => void }) {
  const fmt = useFormat()
  const url = useUrlState()
  const [ask, setAsk] = useState<'off' | 'delete' | null>(null)
  const [testing, setTesting] = useState(false)
  const close = () => setAsk(null)
  const toggle = useApiMutation('workflows.setEnabled', { invalidates: AUTOMATION_DATA, success: (r) => `${r.name}: ${r.enabled ? 'on' : 'off'}`, onSuccess: close })
  const pause = useApiMutation('workflows.setPaused', { invalidates: AUTOMATION_DATA, success: (r) => `${r.name}: ${r.paused ? 'paused' : 'running again'}` })
  const remove = useApiMutation('workflows.delete', { invalidates: AUTOMATION_DATA, success: 'Workflow deleted', onSuccess: close })
  const test = useApiMutation('workflows.test', { silent: true })
  const planned = useApi('automations.runs', { status: 'scheduled', key: `workflow:${w.id}`, page: 1, pageSize: 1 }, { enabled: w.enabled })
  const waiting = w.enabled ? (planned.data?.total ?? 0) : 0

  return (
    <li className="flex items-start gap-4 border-b border-line px-4 py-3.5 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onEdit} className="text-left text-[13px] font-medium text-fg hover:underline">
            {w.name}
          </button>
          {w.enabled && w.needs.length ? (
            <Badge tone="warning" dot>
              Waiting for a connection
            </Badge>
          ) : w.paused ? (
            <Badge tone="warning" dot>
              Paused
            </Badge>
          ) : w.enabled && w.lastStatus === 'failed' ? (
            <Badge tone="danger" dot>
              Last run failed
            </Badge>
          ) : null}
        </div>
        <p className="mt-0.5 text-xs text-fg-muted">{summarize(w)}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle">
          {w.needs.length ? (
            <Link href="/settings/integrations/" className="inline-flex items-center gap-1 text-accent hover:underline">
              <Plug className="size-3" aria-hidden />
              Needs {w.needs.join(' and ')}
            </Link>
          ) : null}
          {w.lastRunAt ? <span>Last ran {fmt.relative(w.lastRunAt)}</span> : w.runs7d ? null : <span>Hasn’t run yet</span>}
          {w.runs7d ? <span>{w.runs7d === 1 ? 'Started once' : `Started ${w.runs7d} times`} in 7 days</span> : null}
          {waiting ? <span>{waiting} planned</span> : null}
        </div>
      </div>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`More for ${w.name}`}>
            <MoreHorizontal />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem icon={<Pencil />} onSelect={onEdit}>
            Edit
          </MenuItem>
          <MenuItem
            icon={<FlaskConical />}
            onSelect={() => {
              setTesting(true)
              test.mutate(toDraft(w))
            }}
          >
            Test
          </MenuItem>
          {w.enabled ? (
            <MenuItem icon={w.paused ? <Play /> : <Pause />} onSelect={() => pause.mutate({ id: w.id, paused: !w.paused })} disabled={pause.isPending}>
              {w.paused ? 'Resume' : 'Pause'}
            </MenuItem>
          ) : null}
          <MenuItem icon={<History />} onSelect={() => url.set({ tab: 'history', key: `workflow:${w.id}`, status: null, page: null })}>
            History
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Trash2 />} danger onSelect={() => setAsk('delete')}>
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <Switch checked={w.enabled} onCheckedChange={(enabled) => (!enabled && waiting ? setAsk('off') : toggle.mutate({ id: w.id, enabled }))} disabled={toggle.isPending || (!w.enabled && w.needs.length > 0)} label={w.name} />
      <ConfirmDialog
        open={ask === 'off'}
        onOpenChange={close}
        title={`Switch off “${w.name}”?`}
        description="Its planned steps will be cancelled and not sent later. To keep them for later, pause it instead."
        confirmLabel="Switch off"
        tone="danger"
        loading={toggle.isPending}
        onConfirm={() => toggle.mutate({ id: w.id, enabled: false })}
      />
      <ConfirmDialog
        open={ask === 'delete'}
        onOpenChange={close}
        title={`Delete “${w.name}”?`}
        description="It stops right away and anything it planned is cancelled. Its history stays."
        confirmLabel="Delete"
        tone="danger"
        loading={remove.isPending}
        onConfirm={() => remove.mutate({ id: w.id })}
      />
      <TestDialog title={w.name} open={testing} onOpenChange={setTesting} result={test.data} error={test.error} loading={test.isPending} />
    </li>
  )
}

function TemplatePicker({ open, onOpenChange, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (d: WorkflowInput) => void }) {
  const connected = useConnected()
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg" title="New workflow" description="Start from a ready-made one and adjust it, or build your own.">
      <ul className="grid gap-2 sm:grid-cols-2">
        <li className="sm:col-span-2">
          <button type="button" onClick={() => onPick(emptyDraft())} className="flex w-full items-center gap-2.5 rounded-lg border border-dashed border-line-strong px-3.5 py-3 text-left text-[13px] font-medium hover:bg-subtle">
            <Plus className="size-4 text-accent" aria-hidden />
            Start from scratch
          </button>
        </li>
        {WORKFLOW_TEMPLATES.map((t) => {
          const missing = workflowMissing(t, connected.set)
          return (
            <li key={t.key}>
              <button type="button" onClick={() => onPick(WorkflowInput.parse(t))} className="flex h-full w-full flex-col items-start rounded-lg border border-line px-3.5 py-3 text-left hover:border-line-strong hover:bg-subtle">
                <span className="block text-[13px] font-medium">{t.name}</span>
                <span className="mt-0.5 block text-xs text-fg-muted">{t.description}</span>
                {!connected.loading && missing.length ? <span className="mt-1.5 block text-xs text-fg-subtle">Needs {namesOf(missing)}</span> : null}
              </button>
            </li>
          )
        })}
      </ul>
    </Dialog>
  )
}

export function Workflows() {
  const q = useApi('workflows.list', {})
  const [picking, setPicking] = useState(false)
  const [editing, setEditing] = useState<{ draft: WorkflowInput; existing: Workflow | null } | null>(null)
  if (q.isError && !q.data) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />
  const add = (
    <Button variant="primary" onClick={() => setPicking(true)}>
      <Plus />
      New workflow
    </Button>
  )
  return (
    <div className="space-y-3">
      {q.data.length ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-fg-muted">Your own “when this happens, do that” rules. New ones start switched off.</p>
            {add}
          </div>
          <Panel>
            <ul>
              {q.data.map((w) => (
                <WorkflowRow key={w.id} w={w} onEdit={() => setEditing({ draft: toDraft(w), existing: w })} />
              ))}
            </ul>
          </Panel>
        </>
      ) : (
        <Panel>
          <EmptyState icon={<WorkflowIcon />} title="Build your first workflow" description="Pick what starts it, when it applies and what NEXORA does. It stays off until you switch it on." action={add} />
        </Panel>
      )}
      <TemplatePicker
        open={picking}
        onOpenChange={setPicking}
        onPick={(draft) => {
          setPicking(false)
          setEditing({ draft, existing: null })
        }}
      />
      {editing ? <WorkflowBuilder key={editing.existing?.id ?? 'new'} initial={editing.draft} existing={editing.existing} onClose={() => setEditing(null)} /> : null}
    </div>
  )
}
