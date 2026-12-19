'use client'

import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowDown, ArrowUp, FlaskConical, Plus, Trash2 } from 'lucide-react'
import { ACTIONS, OPS_FOR, TRIGGERS, integrationDef, triggerDef, workflowMissing, type ActionType, type ConditionOp, type TriggerType, type Workflow, type WorkflowCondition, type WorkflowInput, type WorkflowStep } from '@nexora/shared'
import { Button, Checkbox, Field, Input, Select, Sheet, Textarea, cn } from '@nexora/ui'
import { Notice, useConnected } from '@/components/common'
import { ApiError } from '@/lib/api/types'
import { useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { DAYS, checkDraft, joinWait, namesOf, newCondition, newStep, splitWait, withTrigger, type WaitUnit } from './draft'
import { AUTOMATION_DATA, TestDialog } from './shared'

const GROUPS: { id: (typeof TRIGGERS)[number]['group']; label: string }[] = [
  { id: 'orders', label: 'Orders' },
  { id: 'stock', label: 'Stock' },
  { id: 'messages', label: 'Customer messages' },
  { id: 'ads', label: 'Ads' },
  { id: 'system', label: 'Connections' },
  { id: 'schedule', label: 'On a schedule' }
]

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-b border-line px-5 py-4 last:border-0">
      <div>
        <h3 className="text-[13px] font-semibold">{title}</h3>
        {description ? <p className="text-xs text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  )
}

function ErrorText({ children }: { children?: string }) {
  return children ? (
    <p className="text-xs text-danger" role="alert">
      {children}
    </p>
  ) : null
}

function NumberInput({ value, onChange, ...rest }: { value: number; onChange: (n: number) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(String(value))
  const [seen, setSeen] = useState(value)
  if (value !== seen) {
    setSeen(value)
    if (Number(text) !== value) setText(String(value))
  }
  return (
    <Input
      {...rest}
      type="number"
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        onChange(e.target.value === '' ? 0 : Number(e.target.value))
      }}
      onBlur={() => setText(String(value))}
    />
  )
}

function ConditionRow({ trigger, value, error, onChange, onRemove }: { trigger: TriggerType; value: WorkflowCondition; error?: string; onChange: (c: WorkflowCondition) => void; onRemove: () => void }) {
  const fmt = useFormat()
  const fields = triggerDef(trigger).fields
  const field = fields.find((f) => f.key === value.field) ?? fields[0]!
  const numeric = field.type === 'number' || field.type === 'money'
  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Condition" className="min-w-44 flex-1" value={field.key} onChange={(e) => onChange(newCondition(fields.find((f) => f.key === e.target.value)!))}>
          {fields.map((f) => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Comparison" className="w-36" value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as ConditionOp })}>
          {OPS_FOR[field.type].map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </Select>
        {numeric ? (
          <div className="relative w-32">
            <NumberInput aria-label="Value" step="any" value={Number(value.value) || 0} onChange={(n) => onChange({ ...value, value: n })} className={field.type === 'money' ? 'pr-12' : undefined} />
            {field.type === 'money' ? <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-subtle">{fmt.currency}</span> : null}
          </div>
        ) : field.type === 'choice' ? (
          <Select aria-label="Value" className="w-40" value={String(value.value ?? '')} onChange={(e) => onChange({ ...value, value: e.target.value })}>
            {field.options!.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : field.type === 'text' ? (
          <Input aria-label="Value" className="w-40" value={String(value.value ?? '')} maxLength={200} onChange={(e) => onChange({ ...value, value: e.target.value })} />
        ) : null}
        <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label="Remove condition">
          <Trash2 />
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </li>
  )
}

function StepCard({
  index,
  count,
  draft,
  step,
  error,
  onChange,
  onMove,
  onRemove
}: {
  index: number
  count: number
  draft: WorkflowInput
  step: WorkflowStep
  error?: string
  onChange: (s: WorkflowStep) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
}) {
  const connected = useConnected()
  const text = useRef<HTMLTextAreaElement>(null)
  const def = triggerDef(draft.trigger)
  const action = ACTIONS.find((a) => a.type === step.action)!
  const [unit, setUnit] = useState<WaitUnit>(splitWait(step.waitMinutes).unit)
  const amount = step.waitMinutes / joinWait(1, unit)
  const id = `step-${index}`

  const insert = (key: string) => {
    const el = text.current
    const at = el?.selectionStart ?? step.message.length
    const token = `{{${key}}}`
    // Rendered before the cursor is placed, so typing continues right after the inserted text.
    flushSync(() => onChange({ ...step, message: step.message.slice(0, at) + token + step.message.slice(el?.selectionEnd ?? at) }))
    el?.focus()
    el?.setSelectionRange(at + token.length, at + token.length)
  }

  return (
    <li className={cn('space-y-3 rounded-lg border p-3.5', error ? 'border-danger' : 'border-line')}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-fg-muted">Step {index + 1}</p>
        {count > 1 ? (
          <div className="flex gap-0.5">
            <Button variant="ghost" size="icon-sm" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Move step ${index + 1} up`}>
              <ArrowUp />
            </Button>
            <Button variant="ghost" size="icon-sm" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`Move step ${index + 1} down`}>
              <ArrowDown />
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label={`Remove step ${index + 1}`}>
              <Trash2 />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Do this" htmlFor={`${id}-action`}>
          <Select id={`${id}-action`} value={step.action} onChange={(e) => onChange({ ...step, action: e.target.value as ActionType })}>
            {def.actions.map((a) => (
              <option key={a} value={a}>
                {ACTIONS.find((x) => x.type === a)!.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={index ? 'Wait after the previous step' : 'Wait first'} htmlFor={`${id}-wait`}>
          <div className="flex gap-2">
            <NumberInput id={`${id}-wait`} min={0} className="w-20" value={amount} onChange={(n) => onChange({ ...step, waitMinutes: joinWait(n, unit) })} />
            <Select
              aria-label="Wait unit"
              className="flex-1"
              value={unit}
              onChange={(e) => {
                const u = e.target.value as WaitUnit
                setUnit(u)
                onChange({ ...step, waitMinutes: joinWait(amount, u) })
              }}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </Select>
          </div>
        </Field>
      </div>
      <p className="text-xs text-fg-muted">{action.description}</p>
      {step.action === 'message_customer' ? (
        <Field label="Send with" htmlFor={`${id}-provider`}>
          <Select id={`${id}-provider`} value={step.provider} onChange={(e) => onChange({ ...step, provider: e.target.value as WorkflowStep['provider'] })}>
            <option value="default">Default WhatsApp connection</option>
            {(['wa_baileys', 'wa_cloud'] as const).map((k) =>
              connected.has(k) || step.provider === k ? (
                <option key={k} value={k}>
                  {integrationDef(k).name}
                  {connected.has(k) ? '' : ' (not connected)'}
                </option>
              ) : null
            )}
          </Select>
        </Field>
      ) : null}
      {action.needsMessage ? (
        <Field label="Message" htmlFor={`${id}-message`}>
          <Textarea ref={text} id={`${id}-message`} rows={3} maxLength={1000} value={step.message} onChange={(e) => onChange({ ...step, message: e.target.value })} aria-invalid={!!error} />
          {def.variables.length ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-fg-subtle">Add:</span>
              {def.variables.map((v) => (
                <button key={v.key} type="button" onClick={() => insert(v.key)} className="rounded-md border border-line px-1.5 py-0.5 text-xs text-fg-muted hover:bg-muted hover:text-fg">
                  {v.label}
                </button>
              ))}
            </div>
          ) : null}
        </Field>
      ) : null}
      {step.waitMinutes > 0 && draft.conditions.length ? (
        <label className="flex items-center gap-2 text-[13px]">
          <Checkbox checked={step.recheck} onCheckedChange={(recheck) => onChange({ ...step, recheck })} />
          Check the conditions again before this step
        </label>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </li>
  )
}

/** Trigger → conditions → steps, in plain sentences. Saves switched off; testing never sends. */
export function WorkflowBuilder({ initial, existing, onClose }: { initial: WorkflowInput; existing: Workflow | null; onClose: () => void }) {
  const connected = useConnected()
  const [draft, setDraft] = useState(initial)
  // Keys keep each row's own state with it when rows move or go.
  const [ids, setIds] = useState(() => initial.steps.map((_, i) => i))
  const nextId = useRef(initial.steps.length)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [testing, setTesting] = useState(false)
  const done = { invalidates: AUTOMATION_DATA, onSuccess: onClose }
  const create = useApiMutation('workflows.create', { ...done, success: 'Saved. Switch it on when you’re ready.' })
  const update = useApiMutation('workflows.update', { ...done, success: 'Workflow saved' })
  const test = useApiMutation('workflows.test', { silent: true })
  const def = triggerDef(draft.trigger)
  const isSchedule = def.group === 'schedule'
  const missing = workflowMissing(draft, connected.set)
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)

  const change = (d: WorkflowInput) => {
    setDraft(d)
    setErrors({})
  }
  const setStep = (i: number, s: WorkflowStep) => change({ ...draft, steps: draft.steps.map((x, n) => (n === i ? s : x)) })
  const move = (i: number, by: -1 | 1) => {
    const swap = <T,>(list: T[]) => {
      const next = [...list]
      ;[next[i], next[i + by]] = [next[i + by]!, next[i]!]
      return next
    }
    setIds(swap(ids))
    change({ ...draft, steps: swap(draft.steps) })
  }
  const valid = (d: WorkflowInput) => {
    const r = checkDraft(d)
    setErrors(r.errors)
    return r.data
  }
  const fromServer = (err: unknown) => {
    if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors)
  }
  const save = () => {
    const data = valid(draft)
    if (!data) return
    if (existing) update.mutate({ ...data, id: existing.id }, { onError: fromServer })
    else create.mutate(data, { onError: fromServer })
  }
  const runTest = () => {
    // A name isn't needed to try it out.
    const data = valid({ ...draft, name: draft.name.trim().length < 2 ? 'New workflow' : draft.name })
    if (!data) return
    setTesting(true)
    test.mutate(data)
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o && (!dirty || window.confirm('Close without saving your changes?'))) onClose()
      }}
      width="lg"
      title={existing ? 'Edit workflow' : 'New workflow'}
      description="Choose what starts it, when it applies and what NEXORA does."
      footer={
        <>
          <Button onClick={runTest} loading={test.isPending} className="mr-auto">
            <FlaskConical />
            Test
          </Button>
          {Object.keys(errors).length ? <span className="text-xs text-danger">Check the marked fields</span> : null}
          <Button variant="primary" onClick={save} loading={create.isPending || update.isPending}>
            Save
          </Button>
        </>
      }
    >
      <Section title="Name">
        <Input aria-label="Name" value={draft.name} maxLength={120} placeholder="e.g. Thank big spenders" onChange={(e) => change({ ...draft, name: e.target.value })} aria-invalid={!!errors.name} />
        <ErrorText>{errors.name}</ErrorText>
      </Section>

      <Section title="When" description={def.description}>
        <Select
          aria-label="What starts it"
          value={draft.trigger}
          onChange={(e) => {
            const next = withTrigger(draft, e.target.value as TriggerType)
            setIds(next.steps.map(() => nextId.current++))
            change(next)
          }}
        >
          {GROUPS.map((g) => (
            <optgroup key={g.id} label={g.label}>
              {TRIGGERS.filter((t) => t.group === g.id).map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
        {isSchedule ? (
          <div className="flex gap-3">
            {draft.trigger === 'schedule.weekly' ? (
              <Field label="Day" htmlFor="wf-day" className="w-40">
                <Select id="wf-day" value={draft.schedule.weekday} onChange={(e) => change({ ...draft, schedule: { ...draft.schedule, weekday: Number(e.target.value) } })}>
                  {DAYS.map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <Field label="Time" htmlFor="wf-at" className="w-32" error={errors['schedule.at']}>
              <Input id="wf-at" type="time" value={draft.schedule.at} onChange={(e) => change({ ...draft, schedule: { ...draft.schedule, at: e.target.value } })} />
            </Field>
          </div>
        ) : null}
        {!connected.loading && missing.length ? <Notice tone="info">Connect {namesOf(missing)} before you switch this on. You can save it now.</Notice> : null}
      </Section>

      {def.fields.length ? (
        <Section title="Only if" description={draft.conditions.length ? 'All of these must be true.' : 'Optional. Without conditions it runs every time.'}>
          {draft.conditions.length ? (
            <ul className="space-y-2">
              {draft.conditions.map((c, i) => (
                <ConditionRow
                  key={`${i}-${c.field}`}
                  trigger={draft.trigger}
                  value={c}
                  error={errors[`conditions.${i}`]}
                  onChange={(next) => change({ ...draft, conditions: draft.conditions.map((x, n) => (n === i ? next : x)) })}
                  onRemove={() => change({ ...draft, conditions: draft.conditions.filter((_, n) => n !== i) })}
                />
              ))}
            </ul>
          ) : null}
          {draft.conditions.length < 8 ? (
            <Button size="sm" onClick={() => change({ ...draft, conditions: [...draft.conditions, newCondition(def.fields[0]!)] })}>
              <Plus />
              Add a condition
            </Button>
          ) : null}
        </Section>
      ) : null}

      <Section title="Then">
        <ol className="space-y-3">
          {draft.steps.map((s, i) => (
            <StepCard
              key={ids[i]}
              index={i}
              count={draft.steps.length}
              draft={draft}
              step={s}
              error={errors[`steps.${i}`]}
              onChange={(next) => setStep(i, next)}
              onMove={(by) => move(i, by)}
              onRemove={() => {
                setIds(ids.filter((_, n) => n !== i))
                change({ ...draft, steps: draft.steps.filter((_, n) => n !== i) })
              }}
            />
          ))}
        </ol>
        <ErrorText>{errors.steps}</ErrorText>
        {draft.steps.length < 5 ? (
          <Button
            size="sm"
            onClick={() => {
              setIds([...ids, nextId.current++])
              change({ ...draft, steps: [...draft.steps, newStep(draft.trigger)] })
            }}
          >
            <Plus />
            Add a step
          </Button>
        ) : null}
        <label className="flex items-center gap-2 pt-1 text-[13px]">
          <Checkbox checked={draft.schedule.businessHoursOnly} onCheckedChange={(v) => change({ ...draft, schedule: { ...draft.schedule, businessHoursOnly: v } })} />
          Only during business hours; otherwise wait until you open
        </label>
      </Section>

      {existing?.enabled ? (
        <div className="px-5 py-4">
          <Notice tone="info">This workflow is on. Saving applies your changes right away and cancels steps still planned with the old version.</Notice>
        </div>
      ) : null}
      <TestDialog title={draft.name || 'New workflow'} open={testing} onOpenChange={setTesting} result={test.data} error={test.error} loading={test.isPending} />
    </Sheet>
  )
}
