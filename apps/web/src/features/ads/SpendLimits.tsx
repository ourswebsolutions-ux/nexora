'use client'

import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { SpendGuard } from '@nexora/shared'
import { Badge, Button, Dialog, Field, Input, Panel, Segmented, cn } from '@nexora/ui'
import { useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { useFormat } from '@/lib/format'

function Meter({ label, value, max }: { label: string; value: number; max: number }) {
  const fmt = useFormat()
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  const tone = pct >= 95 ? 'bg-danger' : pct >= 80 ? 'bg-warning' : 'bg-accent'
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-fg-muted">{label}</span>
        <span className="tabular-nums text-fg-muted">
          <span className="font-semibold text-fg">{fmt.money(value, { cents: false })}</span> of {fmt.money(max, { cents: false })}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
        <div className={cn('h-full rounded-full transition-[width] duration-300', tone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function LimitsDialog({ guard, open, onOpenChange }: { guard: SpendGuard; open: boolean; onOpenChange: (v: boolean) => void }) {
  const fmt = useFormat()
  const form = useForm(SpendGuard, guard)
  const { values, set, errors } = form
  const save = useApiMutation('ads.updateGuard', { invalidates: ['ads.overview', 'ads.guard', 'ads.recommendations'], success: 'Spending limits saved', onSuccess: () => onOpenChange(false) })
  const num = (v: string) => (v === '' ? 0 : Number(v))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Spending limits"
      description="NEXORA checks these right before every change it sends to Meta. Nothing can go above them."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => { const d = form.validate(); if (d) save.mutate(d, { onError: form.applyServerError }) }}>
            Save limits
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Changes suggested by NEXORA" hint={values.mode === 'approval' ? 'Every budget change and pause waits for your approval.' : 'Changes inside your limits happen on their own. You still see every change.'}>
          <Segmented
            label="Approval mode"
            value={values.mode}
            onChange={(v) => set('mode', v)}
            options={[
              { value: 'approval', label: 'Ask me first' },
              { value: 'automatic', label: 'Apply automatically' }
            ]}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={`Daily limit (${fmt.currency})`} htmlFor="dailyCap" error={errors.dailyCap}>
            <Input id="dailyCap" type="number" min={0} inputMode="decimal" value={values.dailyCap} onChange={(e) => set('dailyCap', num(e.target.value))} aria-invalid={!!errors.dailyCap} />
          </Field>
          <Field label={`Monthly limit (${fmt.currency})`} htmlFor="monthlyCap" error={errors.monthlyCap}>
            <Input id="monthlyCap" type="number" min={0} inputMode="decimal" value={values.monthlyCap} onChange={(e) => set('monthlyCap', num(e.target.value))} aria-invalid={!!errors.monthlyCap} />
          </Field>
        </div>
        <Field label="Largest budget increase per day" htmlFor="maxInc" error={errors.maxBudgetIncreasePct} hint="Stops sudden jumps, even when a campaign does well.">
          <div className="relative w-40">
            <Input id="maxInc" type="number" min={0} max={100} value={values.maxBudgetIncreasePct} onChange={(e) => set('maxBudgetIncreasePct', num(e.target.value))} className="pr-8" />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-fg-subtle">%</span>
          </div>
        </Field>
      </div>
    </Dialog>
  )
}

export function SpendLimits({ guard, spendToday, spendThisMonth }: { guard: SpendGuard; spendToday: number; spendThisMonth: number }) {
  const [open, setOpen] = useState(false)
  return (
    <Panel className="flex flex-col gap-4 px-4 py-3.5 md:flex-row md:items-center md:gap-6">
      <div className="flex items-center gap-2.5">
        <span className="grid size-8 place-items-center rounded-lg bg-accent-soft text-accent">
          <ShieldCheck className="size-4" aria-hidden />
        </span>
        <div>
          <p className="text-[13px] font-semibold">Spending limits</p>
          <Badge className="mt-0.5" tone={guard.mode === 'approval' ? 'neutral' : 'info'}>
            {guard.mode === 'approval' ? 'Changes need your approval' : `Automatic up to +${guard.maxBudgetIncreasePct}%/day`}
          </Badge>
        </div>
      </div>
      <Meter label="Today" value={spendToday} max={guard.dailyCap} />
      <Meter label="This month" value={spendThisMonth} max={guard.monthlyCap} />
      <Button size="sm" onClick={() => setOpen(true)}>
        Edit limits
      </Button>
      {open ? <LimitsDialog guard={guard} open={open} onOpenChange={setOpen} /> : null}
    </Panel>
  )
}
