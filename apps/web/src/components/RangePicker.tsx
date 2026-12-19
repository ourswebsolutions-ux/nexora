'use client'

import { useState } from 'react'
import { Calendar, Check, ChevronDown } from 'lucide-react'
import type { DateRange } from '@nexora/shared'
import { Button, Input, Popover, PopoverClose, PopoverContent, PopoverTrigger, cn } from '@nexora/ui'
import { RANGE_PRESETS, presetRange, toDay, type RangePreset } from '@/lib/range'
import { useFormat } from '@/lib/format'

export interface RangeValue {
  preset: RangePreset
  range: DateRange
}

export function initialRange(preset: Exclude<RangePreset, 'custom'> = '30d'): RangeValue {
  return { preset, range: presetRange(preset) }
}

export function RangePicker({ value, onChange }: { value: RangeValue; onChange: (v: RangeValue) => void }) {
  const fmt = useFormat()
  const [from, setFrom] = useState(value.range.from)
  const [to, setTo] = useState(value.range.to)
  const today = toDay(new Date())
  const label = value.preset === 'custom' ? `${fmt.day(value.range.from)} – ${fmt.day(value.range.to)}` : RANGE_PRESETS.find((p) => p.id === value.preset)?.label
  const customValid = from && to && from <= to && to <= today

  return (
    <Popover onOpenChange={(open) => open && (setFrom(value.range.from), setTo(value.range.to))}>
      <PopoverTrigger asChild>
        <Button aria-label={`Date range: ${label}`}>
          <Calendar className="text-fg-subtle" />
          {label}
          <ChevronDown className="text-fg-subtle" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        <ul role="listbox" aria-label="Date range">
          {RANGE_PRESETS.map((p) => {
            const selected = value.preset === p.id
            return (
              <li key={p.id}>
                <PopoverClose asChild>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => onChange({ preset: p.id, range: presetRange(p.id) })}
                    className={cn('flex h-8 w-full items-center justify-between rounded-md px-2.5 text-[13px] transition-colors hover:bg-muted', selected ? 'font-semibold text-fg' : 'text-fg-muted')}
                  >
                    {p.label}
                    {selected ? <Check className="size-4 text-accent" strokeWidth={2.5} /> : null}
                  </button>
                </PopoverClose>
              </li>
            )
          })}
        </ul>
        <div className="mt-1.5 border-t border-line px-1.5 pb-1 pt-2.5">
          <p className="mb-2 text-xs font-medium text-fg-muted">Custom range</p>
          <div className="grid grid-cols-2 gap-2">
            <Input type="date" aria-label="From" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className="px-2 text-xs" />
            <Input type="date" aria-label="To" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className="px-2 text-xs" />
          </div>
          <PopoverClose asChild>
            <Button size="sm" variant="primary" className="mt-2 w-full" disabled={!customValid} onClick={() => onChange({ preset: 'custom', range: { from, to } })}>
              Apply
            </Button>
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  )
}
