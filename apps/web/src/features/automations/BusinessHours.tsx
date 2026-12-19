'use client'

import { useState } from 'react'
import { AutomationSettings } from '@nexora/shared'
import { Button, Dialog, Field, Input, Skeleton, cn } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { DAYS } from './draft'

const ORDER = [1, 2, 3, 4, 5, 6, 0]

function HoursForm({ initial, onDone }: { initial: AutomationSettings; onDone: () => void }) {
  const business = useApi('business.get', {}, { staleTime: 5 * 60_000 })
  const form = useForm(AutomationSettings, initial)
  const h = form.values.businessHours
  const patch = (p: Partial<AutomationSettings['businessHours']>) => form.setValues((v) => ({ businessHours: { ...v.businessHours, ...p } }))
  const save = useApiMutation('automations.updateSettings', { invalidates: ['automations.settings'], success: 'Business hours saved', onSuccess: onDone })
  const submit = () => {
    const d = form.validate()
    if (d) save.mutate(d, { onError: form.applyServerError })
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium">Open on</legend>
        <div className="flex flex-wrap gap-1.5">
          {ORDER.map((d) => {
            const on = h.days.includes(d)
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                aria-label={DAYS[d]}
                onClick={() => patch({ days: on ? h.days.filter((x) => x !== d) : [...h.days, d] })}
                className={cn('h-8 w-12 rounded-lg border text-[13px] font-medium transition-colors', on ? 'border-accent bg-accent-soft text-accent' : 'border-line text-fg-muted hover:bg-subtle')}
              >
                {DAYS[d]!.slice(0, 3)}
              </button>
            )
          })}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Opens" htmlFor="bh-from">
          <Input id="bh-from" type="time" value={h.from} onChange={(e) => patch({ from: e.target.value })} />
        </Field>
        <Field label="Closes" htmlFor="bh-to">
          <Input id="bh-to" type="time" value={h.to} onChange={(e) => patch({ to: e.target.value })} />
        </Field>
      </div>
      {Object.values(form.errors)[0] ? (
        <p className="text-xs text-danger" role="alert">
          {Object.values(form.errors)[0]}
        </p>
      ) : null}
      {business.data ? <p className="text-xs text-fg-subtle">Times are in your business time zone, {business.data.timezone.replaceAll('_', ' ')}.</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  )
}

export function BusinessHoursDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Business hours" description="Used by conditions and by steps you limit to business hours.">
      {open ? <Hours onDone={() => onOpenChange(false)} /> : null}
    </Dialog>
  )
}

function Hours({ onDone }: { onDone: () => void }) {
  const q = useApi('automations.settings', {})
  const [initial, setInitial] = useState<AutomationSettings | null>(null)
  if (!initial && q.data) setInitial(q.data)
  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return initial ? <HoursForm initial={initial} onDone={onDone} /> : <Skeleton className="h-40" />
}
