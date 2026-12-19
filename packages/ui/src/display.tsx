import * as React from 'react'
import { ArrowDownRight, ArrowUpRight } from 'lucide-react'
import { cn } from './cn'

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent'

const toneText: Record<Tone, string> = {
  neutral: 'text-fg-muted',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  info: 'text-info',
  accent: 'text-accent'
}
const toneBg: Record<Tone, string> = {
  neutral: 'bg-transparent ring-1 ring-inset ring-line',
  success: 'bg-success-soft',
  warning: 'bg-warning-soft',
  danger: 'bg-danger-soft',
  info: 'bg-info-soft',
  accent: 'bg-accent-soft'
}
const toneDot: Record<Tone, string> = {
  neutral: 'bg-fg-subtle',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  accent: 'bg-accent'
}

export function Badge({ tone = 'neutral', dot, children, className }: { tone?: Tone; dot?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-5.5 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-xs font-medium', toneBg[tone], toneText[tone], className)}>
      {dot ? <span className={cn('size-1.5 rounded-full', toneDot[tone])} aria-hidden /> : null}
      {children}
    </span>
  )
}

export function StatusDot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return (
    <span className={cn('relative inline-flex size-2', className)} aria-hidden>
      {pulse ? <span className={cn('absolute inset-0 animate-ping rounded-full opacity-50', toneDot[tone])} /> : null}
      <span className={cn('relative inline-flex size-2 rounded-full', toneDot[tone])} />
    </span>
  )
}

/** A plain bordered surface. Used sparingly: tables and lists are preferred over card grids. */
export function Panel({ className, children, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('rounded-xl border border-line bg-surface shadow-sm', className)} {...props}>
      {children}
    </div>
  )
}

export function PanelHeader({ title, description, actions, className }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-start justify-between gap-3 px-4 pb-2 pt-3.5', className)}>
      <div className="min-w-0">
        <h2 className="text-[13px] font-semibold text-fg">{title}</h2>
        {description ? <p className="mt-0.5 text-xs text-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  )
}

export function PageHeader({ title, description, actions, className }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-h-8.5 flex-wrap justify-between gap-x-6 gap-y-3', description ? 'items-end' : 'items-center', className)}>
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-[-0.015em] text-fg">{title}</h1>
        {description ? <p className="mt-1 text-[13px] text-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function Delta({ value, previous, invert, format = 'pct' }: { value: number | null; previous: number | null; invert?: boolean; format?: 'pct' | 'points' }) {
  if (value === null || previous === null || previous === 0) return null
  const change = format === 'pct' ? ((value - previous) / Math.abs(previous)) * 100 : value - previous
  if (!Number.isFinite(change)) return null
  const up = change >= 0
  const good = invert ? !up : up
  const Icon = up ? ArrowUpRight : ArrowDownRight
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium tabular-nums', Math.abs(change) < 0.5 ? 'text-fg-subtle' : good ? 'text-success' : 'text-danger')}>
      <Icon className="size-3.5" aria-hidden />
      {Math.abs(change).toFixed(format === 'pct' ? (Math.abs(change) < 10 ? 1 : 0) : 2)}
      {format === 'pct' ? '%' : ''}
      <span className="sr-only">{up ? 'increase' : 'decrease'} versus the previous period</span>
    </span>
  )
}

export function Stat({
  label,
  value,
  delta,
  hint,
  className
}: {
  label: React.ReactNode
  value: React.ReactNode
  delta?: React.ReactNode
  hint?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1 px-4 py-3.5', className)}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-fg-muted">{label}</div>
      <div className="flex items-baseline gap-2">
        <div className="truncate text-[22px] font-semibold tracking-[-0.02em] tabular-nums text-fg">{value}</div>
        {delta}
      </div>
      {hint ? <div className="line-clamp-2 text-xs text-fg-subtle">{hint}</div> : null}
    </div>
  )
}

export function EmptyState({
  icon,
  media,
  title,
  description,
  action,
  className,
  compact
}: {
  icon?: React.ReactNode
  /** Shown as given, in place of the icon tile (e.g. brand logos). */
  media?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  className?: string
  compact?: boolean
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center', compact ? 'gap-2 px-6 py-8' : 'gap-3 px-6 py-14', className)}>
      {media ?? (icon ? <div className="grid size-10 place-items-center rounded-xl border border-line bg-subtle text-fg-muted [&_svg]:size-5">{icon}</div> : null)}
      <div className="max-w-sm">
        <p className="text-sm font-semibold text-fg">{title}</p>
        {description ? <p className="mt-1 text-[13px] text-fg-muted">{description}</p> : null}
      </div>
      {action ? <div className="mt-1 flex items-center gap-2">{action}</div> : null}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-muted', className)} aria-hidden />
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-subtle px-1 font-sans text-2xs font-medium text-fg-muted', className)}>{children}</kbd>
}

// Deep enough for white initials (4.5:1 or more), in the same order so a name keeps its colour family.
const AVATAR_TONES = ['#4f46e5', '#0369a1', '#0f766e', '#b45309', '#dc2626', '#7c3aed', '#be185d', '#475569']

export function Avatar({ name, size = 32, className }: { name: string; size?: number; className?: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('')
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const color = AVATAR_TONES[hash % AVATAR_TONES.length]
  return (
    <span
      className={cn('inline-grid shrink-0 place-items-center rounded-full font-semibold text-white', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: color }}
      aria-hidden
    >
      {initials || '?'}
    </span>
  )
}

/* ------------------------------------------------------------------ Table */

export function Table({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('w-full overflow-x-auto', className)}>
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  )
}

export function THead({ children }: { children: React.ReactNode }) {
  return <thead className="border-b border-line bg-subtle/60">{children}</thead>
}

export function TH({ children, className, align = 'left' }: { children?: React.ReactNode; className?: string; align?: 'left' | 'right' | 'center' }) {
  return (
    <th scope="col" className={cn('h-9 whitespace-nowrap px-3 text-xs font-medium text-fg-muted first:pl-4 last:pr-4', align === 'right' && 'text-right', align === 'center' && 'text-center', className)}>
      {children}
    </th>
  )
}

export function TR({ children, className, onClick, selected }: { children: React.ReactNode; className?: string; onClick?: () => void; selected?: boolean }) {
  return (
    <tr
      onClick={onClick}
      onKeyDown={onClick ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick()) : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-selected={selected || undefined}
      className={cn('h-(--row-h) border-b border-line last:border-0 transition-colors', onClick && 'cursor-pointer hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none', selected && 'bg-accent/6 hover:bg-accent/6', className)}
    >
      {children}
    </tr>
  )
}

export function TD({ children, className, align = 'left' }: { children?: React.ReactNode; className?: string; align?: 'left' | 'right' | 'center' }) {
  return <td className={cn('whitespace-nowrap px-3 first:pl-4 last:pr-4', align === 'right' && 'text-right tabular-nums', align === 'center' && 'text-center', className)}>{children}</td>
}
