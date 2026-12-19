'use client'

import Link from 'next/link'
import { AlertCircle, Hourglass, RotateCw } from 'lucide-react'
import type { IntegrationKind } from '@nexora/shared'
import { integrationDef } from '@nexora/shared'
import { Badge, Button, EmptyState, buttonClass, cn, type Tone } from '@nexora/ui'
import { errorMessage, isNotAvailable } from '@/lib/api/types'
import { useApi } from '@/lib/api/hooks'
import { BrandLogo, distinctBrands } from '@/features/integrations/BrandLogo'

/** Which integrations are connected and switched on. */
export function useConnected() {
  const q = useApi('integrations.list', {}, { staleTime: 60_000 })
  const set = new Set((q.data ?? []).filter((i) => i.status === 'connected' && i.enabled).map((i) => i.kind))
  return {
    loading: q.isLoading,
    has: (k: IntegrationKind) => set.has(k),
    any: (...ks: IntegrationKind[]) => ks.some((k) => set.has(k)),
    set
  }
}

/** The empty state for a module whose integration isn't connected: one sentence, one button. */
export function ConnectPrompt({ kinds, title, description, compact }: { kinds: IntegrationKind[]; title?: string; description: string; compact?: boolean }) {
  const names = kinds.map((k) => integrationDef(k).name)
  return (
    <EmptyState
      compact={compact}
      media={
        <span className="flex -space-x-2" aria-hidden>
          {distinctBrands(kinds).map((k, i) => (
            <BrandLogo key={k} kind={k} className={cn('size-10', i > 0 && 'shadow-[0_0_0_2px_var(--surface)]')} />
          ))}
        </span>
      }
      title={title ?? `Connect ${names.join(' or ')}`}
      description={description}
      action={
        <Link href={`/settings/integrations/?connect=${kinds[0]}`} className={buttonClass('primary')}>
          Connect {names[0]}
        </Link>
      }
    />
  )
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  // A feature from a later phase: say so plainly, and offer no retry that could never work.
  if (isNotAvailable(error)) {
    return <EmptyState className={className} compact icon={<Hourglass />} title="Arrives in a later update" description={errorMessage(error)} />
  }
  return (
    <EmptyState
      className={className}
      compact
      icon={<AlertCircle />}
      title="This didn’t load"
      description={errorMessage(error)}
      action={
        onRetry ? (
          <Button size="sm" onClick={onRetry}>
            <RotateCw />
            Try again
          </Button>
        ) : undefined
      }
    />
  )
}

/** A one-line notice above content (e.g. "Shopify is disconnected"). */
export function Notice({ tone = 'warning', children, action, className }: { tone?: Tone; children: React.ReactNode; action?: React.ReactNode; className?: string }) {
  const toneClass = tone === 'danger' ? 'border-danger/25 bg-danger-soft text-danger' : tone === 'info' ? 'border-info/25 bg-info-soft text-info' : tone === 'success' ? 'border-success/25 bg-success-soft text-success' : 'border-warning/25 bg-warning-soft text-warning'
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3.5 py-2.5 text-[13px]', toneClass, className)} role="status">
      <AlertCircle className="size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-fg">{children}</div>
      {action}
    </div>
  )
}

export function ChannelBadge({ channel }: { channel: 'whatsapp' | 'messenger' | 'instagram' }) {
  const label = { whatsapp: 'WhatsApp', messenger: 'Messenger', instagram: 'Instagram' }[channel]
  return <Badge>{label}</Badge>
}
