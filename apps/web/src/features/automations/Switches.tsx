'use client'

import { useState } from 'react'
import Link from 'next/link'
import { BellRing, FileText, FlaskConical, History, MoreHorizontal, Pause, Play, Plug, SlidersHorizontal } from 'lucide-react'
import { AUTOMATIONS, AUTOMATION_GROUPS, integrationDef, missingRequirements, type AutomationDefinition, type AutomationGroup, type AutomationState, type ConfigField, type IntegrationKind } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, Input, Menu, MenuContent, MenuItem, MenuTrigger, Panel, Segmented, Select, Skeleton, Switch, cn } from '@nexora/ui'
import { ErrorState, useConnected } from '@/components/common'
import { BrandLogo } from '@/features/integrations/BrandLogo'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { useUrlState } from '@/lib/url-state'
import { AUTOMATION_DATA, TestDialog } from './shared'

type Filter = 'all' | 'on' | AutomationGroup
const FILTERS: Filter[] = ['all', 'on', ...AUTOMATION_GROUPS.map((g) => g.id)]
const FILTER_LABEL: Record<Filter, string> = { all: 'All', on: 'On', orders: 'Orders', ads: 'Ads', messaging: 'Messages', business: 'Reports & alerts' }
const AI_KINDS: IntegrationKind[] = ['openai', 'gemini', 'claude']

/** The services an automation works with, as logos: the channel or store first, the AI last, two at most. */
function logosFor(def: AutomationDefinition, has: (k: IntegrationKind) => boolean): IntegrationKind[] {
  const pick = (g: IntegrationKind[]) => g.find(has) ?? g[0]
  const isAi = (g: IntegrationKind[]) => g.every((k) => AI_KINDS.includes(k))
  const kinds = [...def.requires.filter((g) => g.length && !isAi(g)), ...def.requires.filter((g) => g.length && isAi(g))].flatMap((g) => pick(g) ?? [])
  return [...new Set(kinds)].slice(0, 2)
}

function AutomationLogo({ def }: { def: AutomationDefinition }) {
  const connected = useConnected()
  const kinds = logosFor(def, connected.has)
  if (!kinds.length) {
    const Icon = def.key.endsWith('alerts') ? BellRing : FileText
    return (
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-subtle text-fg-muted ring-1 ring-inset ring-line" aria-hidden>
        <Icon className="size-4.5" />
      </span>
    )
  }
  return (
    <span className="flex shrink-0 -space-x-1.5" aria-hidden>
      {kinds.map((k, i) => (
        <BrandLogo key={k} kind={k} className={cn(i > 0 && 'shadow-[0_0_0_2px_var(--surface)]')} />
      ))}
    </span>
  )
}

/** An automation's few settings, in a dialog so the grid stays tidy. Closes once they are saved. */
function ConfigDialog({ def, state, onClose }: { def: AutomationDefinition; state: AutomationState; onClose: () => void }) {
  const fmt = useFormat()
  const connected = useConnected()
  const [values, setValues] = useState<Record<string, string | number | boolean>>(() => Object.fromEntries(def.config.map((f) => [f.key, state.config[f.key] ?? f.default])))
  const save = useApiMutation('automations.updateConfig', { invalidates: ['automations.list'], success: 'Settings saved', onSuccess: onClose })
  const dirty = def.config.some((f) => (state.config[f.key] ?? f.default) !== values[f.key])
  const unit = (f: Extract<ConfigField, { type: 'number' }>) => (f.unit === 'currency' ? fmt.currency : f.unit)

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? null : onClose())}
      title={def.title}
      description={def.description}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({ key: def.key, config: values })}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {def.config.map((f) =>
          f.type === 'number' ? (
            <Field key={f.key} label={f.label} htmlFor={`${def.key}-${f.key}`}>
              <div className="relative">
                <Input id={`${def.key}-${f.key}`} type="number" min={f.min} max={f.max} value={String(values[f.key])} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value === '' ? '' : Number(e.target.value) }))} className="pr-24" />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-subtle">{unit(f)}</span>
              </div>
            </Field>
          ) : f.type === 'select' ? (
            <Field key={f.key} label={f.label} htmlFor={`${def.key}-${f.key}`}>
              <Select id={`${def.key}-${f.key}`} value={String(values[f.key])} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field key={f.key} label={f.label} htmlFor={`${def.key}-${f.key}`}>
              <Select id={`${def.key}-${f.key}`} value={String(values[f.key])} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}>
                <option value="default">Default WhatsApp connection</option>
                {connected.has('wa_baileys') ? <option value="wa_baileys">{integrationDef('wa_baileys').name}</option> : null}
                {connected.has('wa_cloud') ? <option value="wa_cloud">{integrationDef('wa_cloud').name}</option> : null}
              </Select>
            </Field>
          )
        )}
      </div>
    </Dialog>
  )
}

function AutomationCard({ def, state }: { def: AutomationDefinition; state: AutomationState }) {
  const fmt = useFormat()
  const connected = useConnected()
  const url = useUrlState()
  const [open, setOpen] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [testing, setTesting] = useState(false)
  const toggle = useApiMutation('automations.setEnabled', {
    invalidates: AUTOMATION_DATA,
    success: (s) => `${def.title}: ${s.enabled ? 'on' : 'off'}`,
    onSuccess: () => setConfirmOff(false)
  })
  const pause = useApiMutation('automations.setPaused', { invalidates: AUTOMATION_DATA, success: (s) => `${def.title}: ${s.paused ? 'paused' : 'running again'}` })
  const test = useApiMutation('automations.test', { silent: true })
  const missing = missingRequirements(def, connected.set)
  const blocked = missing.length > 0
  const firstMissing = missing[0]?.[0]
  const waiting = state.enabled && blocked
  const failed = state.enabled && !waiting && !state.paused && state.lastStatus === 'failed'
  const running = state.enabled && !waiting && !state.paused && !failed

  return (
    <li
      className={cn(
        'flex flex-col rounded-xl border bg-surface transition-[border-color] duration-150',
        running ? 'border-[color-mix(in_oklab,var(--success)_38%,var(--line))]' : failed ? 'border-[color-mix(in_oklab,var(--danger)_38%,var(--line))]' : waiting || state.paused ? 'border-[color-mix(in_oklab,var(--warning)_38%,var(--line))]' : 'border-line'
      )}
    >
      <div className="flex items-start gap-3 px-3.5 pt-3.5">
        <AutomationLogo def={def} />
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium leading-5 text-fg">{def.title}</h3>
          <div className="mt-0.5 text-xs">
            {waiting ? (
              <Badge tone="warning" dot>
                Waiting for a connection
              </Badge>
            ) : state.paused ? (
              <Badge tone="warning" dot>
                Paused
              </Badge>
            ) : failed ? (
              <Badge tone="danger" dot>
                Last run failed
              </Badge>
            ) : running ? (
              <span className="flex items-center gap-1.5 font-medium text-success">
                <span className="size-1.5 rounded-full bg-current" aria-hidden />
                On
              </span>
            ) : (
              <span className="text-fg-subtle">Off</span>
            )}
          </div>
        </div>
        <Switch
          checked={state.enabled}
          onCheckedChange={(enabled) => (!enabled && state.scheduled ? setConfirmOff(true) : toggle.mutate({ key: def.key, enabled }))}
          disabled={toggle.isPending || (!state.enabled && blocked)}
          label={def.title}
        />
      </div>
      <p className="px-3.5 pb-3 pt-2 text-xs leading-relaxed text-fg-muted">{def.description}</p>
      <div className="mt-auto flex min-h-11 items-center gap-x-3 gap-y-1 border-t border-line py-1.5 pl-3.5 pr-1.5 text-xs">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {blocked ? (
            <Link href={`/settings/integrations/?connect=${firstMissing}`} className="inline-flex items-center gap-1 text-accent hover:underline">
              <Plug className="size-3" aria-hidden />
              Needs {missing.map((g) => g.map((k) => integrationDef(k).name).join(' or ')).join(' and ')}
            </Link>
          ) : state.lastRunAt ? (
            <span className="text-fg-subtle">Last ran {fmt.relative(state.lastRunAt)}</span>
          ) : state.enabled ? (
            <span className="text-fg-subtle">Not run yet</span>
          ) : null}
          {state.scheduled ? (
            <Link href={`/automations/?tab=history&status=scheduled&key=${def.key}`} className="text-fg-muted hover:text-fg hover:underline">
              {state.scheduled} planned
            </Link>
          ) : null}
        </div>
        {def.config.length ? (
          <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
            <SlidersHorizontal />
            Settings
          </Button>
        ) : null}
        <Menu>
          <MenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`More for ${def.title}`}>
              <MoreHorizontal />
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              icon={<FlaskConical />}
              onSelect={() => {
                setTesting(true)
                test.mutate({ key: def.key })
              }}
            >
              Test
            </MenuItem>
            {state.enabled ? (
              <MenuItem icon={state.paused ? <Play /> : <Pause />} onSelect={() => pause.mutate({ key: def.key, paused: !state.paused })} disabled={pause.isPending}>
                {state.paused ? 'Resume' : 'Pause'}
              </MenuItem>
            ) : null}
            <MenuItem icon={<History />} onSelect={() => url.set({ tab: 'history', key: def.key, status: null, page: null, group: null })}>
              History
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {open && def.config.length ? <ConfigDialog def={def} state={state} onClose={() => setOpen(false)} /> : null}
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title={`Switch off “${def.title}”?`}
        description={`${state.scheduled} planned step${state.scheduled === 1 ? '' : 's'} will be cancelled and not sent later. To keep them for later, pause it instead.`}
        confirmLabel="Switch off"
        tone="danger"
        loading={toggle.isPending}
        onConfirm={() => toggle.mutate({ key: def.key, enabled: false })}
      />
      <TestDialog title={def.title} open={testing} onOpenChange={setTesting} result={test.data} error={test.error} loading={test.isPending} />
    </li>
  )
}

function CardGrid({ defs, byKey }: { defs: AutomationDefinition[]; byKey: Map<string, AutomationState> }) {
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {defs.map((d) => {
        const st = byKey.get(d.key)
        return st ? <AutomationCard key={d.key} def={d} state={st} /> : null
      })}
    </ul>
  )
}

export function Switches() {
  const url = useUrlState()
  const q = useApi('automations.list', {})
  if (q.isError) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />
  const byKey = new Map(q.data.map((s) => [s.key, s]))
  const isOn = (d: AutomationDefinition) => byKey.get(d.key)?.enabled === true
  const raw = url.get('group')
  const filter: Filter = FILTERS.includes(raw as Filter) ? (raw as Filter) : 'all'
  const inFilter = (f: Filter) => (f === 'all' ? AUTOMATIONS : f === 'on' ? AUTOMATIONS.filter(isOn) : AUTOMATIONS.filter((a) => a.group === f))
  const onCount = AUTOMATIONS.filter(isOn).length
  const groups = filter === 'all' ? AUTOMATION_GROUPS : AUTOMATION_GROUPS.filter((g) => g.id === filter)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="-mx-1 max-w-full overflow-x-auto px-1">
          <Segmented label="Show" value={filter} onChange={(v) => url.set({ group: v === 'all' ? null : v })} options={FILTERS.map((f) => ({ value: f, label: FILTER_LABEL[f], count: inFilter(f).length }))} />
        </div>
        <p className="flex items-center gap-2 text-[13px] text-fg-muted">
          On
          <span className="grid h-5 min-w-5 place-items-center rounded-md bg-muted px-1.5 text-xs font-medium tabular-nums text-fg">{onCount}</span>
          <span className="text-fg-subtle">of {AUTOMATIONS.length} · all optional</span>
        </p>
      </div>

      {filter === 'on' ? (
        onCount ? (
          <CardGrid defs={inFilter('on')} byKey={byKey} />
        ) : (
          <Panel>
            <EmptyState compact icon={<Plug />} title="Nothing is switched on" description="Every automation is optional. Switch one on when you want NEXORA to do it for you." />
          </Panel>
        )
      ) : (
        groups.map((g) => {
          const defs = AUTOMATIONS.filter((a) => a.group === g.id)
          const on = defs.filter(isOn).length
          return (
            <section key={g.id} aria-labelledby={`grp-${g.id}`}>
              <div className="mb-2.5 flex items-end justify-between gap-3">
                <div>
                  <h2 id={`grp-${g.id}`} className="text-sm font-semibold">
                    {g.title}
                  </h2>
                  <p className="text-xs text-fg-muted">{g.description}</p>
                </div>
                <span className="text-xs tabular-nums text-fg-subtle">
                  {on} of {defs.length} on
                </span>
              </div>
              <CardGrid defs={defs} byKey={byKey} />
            </section>
          )
        })
      )}
    </div>
  )
}
