'use client'

import * as React from 'react'
import { Checkbox as RCheckbox, Switch as RSwitch } from 'radix-ui'
import { Check, ChevronDown, Loader2 } from 'lucide-react'
import { cn } from './cn'

/* ----------------------------------------------------------------- Button */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle'
type ButtonSize = 'sm' | 'md' | 'icon' | 'icon-sm'

const buttonBase =
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium leading-none transition-[background,color,box-shadow,opacity,border-color] duration-150 select-none disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none [&_svg]:shrink-0'

// Every variant has a hover and a pressed state; focus uses the global ring (styles.css).
const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-fg shadow-sm hover:bg-accent-hover active:bg-accent-hover active:shadow-none',
  secondary: 'bg-surface text-fg border border-line shadow-sm hover:bg-subtle hover:border-line-strong active:bg-muted active:shadow-none',
  ghost: 'text-fg-muted hover:bg-muted hover:text-fg active:bg-line/70',
  subtle: 'bg-muted text-fg hover:bg-line active:bg-line-strong/60',
  danger: 'bg-danger text-white shadow-sm hover:opacity-90 active:opacity-80 active:shadow-none'
}

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-xs [&_svg]:size-3.5',
  md: 'h-8.5 px-3.5 text-[13px] [&_svg]:size-4',
  icon: 'size-8.5 [&_svg]:size-4',
  'icon-sm': 'size-7 [&_svg]:size-3.5'
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, className, children, disabled, type = 'button', ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonBase, buttonVariants[variant], buttonSizes[size], className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? <Loader2 className="animate-spin" aria-hidden /> : null}
      {children}
    </button>
  )
})

export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className?: string): string {
  return cn(buttonBase, buttonVariants[variant], buttonSizes[size], className)
}

/* ------------------------------------------------------------ Text fields */

const fieldBase =
  'w-full rounded-lg border border-line bg-surface text-fg placeholder:text-fg-subtle shadow-sm transition-[border,box-shadow] duration-150 hover:border-line-strong focus:border-accent focus:outline-none focus:ring-3 focus:ring-accent-soft disabled:opacity-60 aria-invalid:border-danger aria-invalid:focus:ring-danger-soft'

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref
) {
  return <input ref={ref} className={cn(fieldBase, 'h-8.5 px-3 text-[13px]', className)} {...props} />
})

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, rows = 4, ...props }, ref) {
    return <textarea ref={ref} rows={rows} className={cn(fieldBase, 'px-3 py-2 text-[13px] leading-relaxed', className)} {...props} />
  }
)

/** Native select: accessible, keyboard-friendly and consistent on every platform. */
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, children, ...props },
  ref
) {
  return (
    <div className={cn('relative', className)}>
      <select ref={ref} className={cn(fieldBase, 'h-8.5 appearance-none pl-3 pr-8 text-[13px]')} {...props}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
    </div>
  )
})

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className,
  optional
}: {
  label: React.ReactNode
  hint?: React.ReactNode
  error?: string | null
  htmlFor?: string
  children: React.ReactNode
  className?: string
  optional?: boolean
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-fg">
        {label}
        {optional ? <span className="ml-1.5 font-normal text-fg-subtle">Optional</span> : null}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-fg-subtle">{hint}</p>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------- Switch, Checkbox */

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  size = 'md',
  ...rest
}: {
  checked: boolean
  onCheckedChange: (value: boolean) => void
  disabled?: boolean
  /** Accessible name when there is no visible label element. */
  label?: string
  size?: 'sm' | 'md'
  id?: string
}) {
  const sm = size === 'sm'
  return (
    <RSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={label}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
        'bg-line-strong data-[state=checked]:bg-accent',
        sm ? 'h-4.5 w-8' : 'h-5.5 w-9.5'
      )}
      {...rest}
    >
      <RSwitch.Thumb
        className={cn(
          'block rounded-full bg-white shadow-sm transition-transform duration-150 will-change-transform',
          sm
            ? 'size-3.5 translate-x-0.5 data-[state=checked]:translate-x-[14px]'
            : 'size-4.5 translate-x-0.5 data-[state=checked]:translate-x-[16px]'
        )}
      />
    </RSwitch.Root>
  )
}

export function Checkbox({
  checked,
  onCheckedChange,
  disabled,
  label,
  id
}: {
  checked: boolean
  onCheckedChange: (value: boolean) => void
  disabled?: boolean
  label?: string
  id?: string
}) {
  return (
    <RCheckbox.Root
      id={id}
      checked={checked}
      onCheckedChange={(v) => onCheckedChange(v === true)}
      disabled={disabled}
      aria-label={label}
      className="grid size-4 shrink-0 place-items-center rounded-[5px] border border-line-strong bg-surface shadow-sm transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent disabled:opacity-50"
    >
      <RCheckbox.Indicator>
        <Check className="size-3 text-accent-fg" strokeWidth={3} />
      </RCheckbox.Indicator>
    </RCheckbox.Root>
  )
}

/* --------------------------------------------------------- Segmented ---- */

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  label,
  className
}: {
  value: T
  onChange: (value: T) => void
  /** `name`: the option's spoken name, required when `label` is only an icon. */
  options: { value: T; label: React.ReactNode; count?: number; name?: string }[]
  size?: 'sm' | 'md'
  label: string
  className?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex rounded-lg bg-muted p-0.5', className)}>
      {options.map((o) => {
        const active = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={o.name}
            title={o.name}
            onClick={() => onChange(o.value)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md font-medium transition-[background,color,box-shadow] duration-150',
              size === 'sm' ? 'h-6 px-2 text-xs' : 'h-7.5 px-3 text-[13px]',
              active ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
            )}
          >
            {o.label}
            {o.count !== undefined ? <span className={cn('tabular-nums', active ? 'text-fg-muted' : 'text-fg-subtle')}>{o.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ Tabs */

/** The underline style shared by section tabs and the Settings navigation. */
export function tabClass(active: boolean): string {
  return cn(
    '-mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 pb-2.5 pt-1 text-[13px] font-medium transition-colors',
    active ? 'border-accent text-fg' : 'border-transparent text-fg-muted hover:border-line-strong hover:text-fg'
  )
}

/**
 * Sections of one page (Analytics, Automations, AI support). Small value switches, such as
 * Day / Week / Month, use `Segmented` instead. Arrow keys, Home and End move between tabs.
 */
export function Tabs<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  actions
}: {
  value: T
  onChange: (value: T) => void
  options: readonly { value: T; label: React.ReactNode; count?: number }[]
  label: string
  className?: string
  /** Shown at the right end of the tab row. */
  actions?: React.ReactNode
}) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([])
  const move = (e: React.KeyboardEvent, i: number) => {
    const last = options.length - 1
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1
    if (next < 0) return
    e.preventDefault()
    onChange(options[next]!.value)
    refs.current[next]?.focus()
  }
  return (
    <div className={cn('flex items-end justify-between gap-3 border-b border-line', className)}>
      <div role="tablist" aria-label={label} className="-mb-px flex min-w-0 gap-1 overflow-x-auto">
        {options.map((o, i) => {
          const active = o.value === value
          return (
            <button
              key={o.value}
              ref={(el) => {
                refs.current[i] = el
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(o.value)}
              onKeyDown={(e) => move(e, i)}
              className={cn(tabClass(active), 'mb-0')}
            >
              {o.label}
              {o.count !== undefined ? <span className="tabular-nums text-fg-subtle">{o.count}</span> : null}
            </button>
          )
        })}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5 pb-1.5">{actions}</div> : null}
    </div>
  )
}
