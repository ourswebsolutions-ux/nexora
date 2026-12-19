'use client'

import { useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { FlaskConical } from 'lucide-react'
import type { EndpointId } from '@nexora/shared'
import { Button, Popover, PopoverContent, PopoverTrigger, Tooltip, cn } from '@nexora/ui'
import { DATA_SOURCE, USING_SAMPLE_DATA, isSampleEndpoint, resetSampleData } from '@/lib/api/client'

const HYBRID = DATA_SOURCE === 'hybrid'

/**
 * Always visible while the app runs on development sample data, so nothing on screen can be
 * mistaken for real business numbers. Absent from production builds.
 */
export function SampleDataBadge({ collapsed }: { collapsed?: boolean }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  if (!USING_SAMPLE_DATA) return null

  const trigger = (
    <button
      type="button"
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-lg border border-dashed border-warning/40 bg-warning-soft px-2 text-xs font-medium text-warning transition-colors hover:border-warning/70',
        collapsed && 'justify-center px-0'
      )}
    >
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      {!collapsed ? <span className="truncate">{HYBRID ? 'Partly sample data' : 'Sample data'}</span> : <span className="sr-only">Sample data</span>}
    </button>
  )

  return (
    <Popover>
      {collapsed ? (
        <Tooltip content="Sample data" side="right">
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        </Tooltip>
      ) : (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      )}
      <PopoverContent side="right" align="end" className="w-72 p-4">
        <p className="text-[13px] font-semibold text-fg">{HYBRID ? 'Some screens show sample data' : 'You’re looking at sample data'}</p>
        <p className="mt-1 text-xs leading-relaxed text-fg-muted">
          {HYBRID
            ? 'Most of what you see is real and comes from your NEXORA server. A few screens still use a made-up store; pages that show it are labelled.'
            : 'This development build uses a made-up store so every screen can be tried. Nothing is sent to Shopify, Meta or WhatsApp, and no real customers are involved.'}
        </p>
        <Button
          size="sm"
          className="mt-3"
          loading={busy}
          onClick={async () => {
            setBusy(true)
            await resetSampleData()
            await qc.invalidateQueries()
            setBusy(false)
          }}
        >
          Reset sample data
        </Button>
      </PopoverContent>
    </Popover>
  )
}

/** Shell-wide queries (sidebar counts) are covered by the sidebar badge, not the page label. */
const SHELL_QUERIES = new Set<EndpointId>(['orders.counts', 'inbox.counts'])

/**
 * In hybrid development, labels any page whose content comes partly from sample data, so made-up
 * numbers are never mistaken for real ones next to real settings.
 */
export function SampleDataNotice() {
  const qc = useQueryClient()
  const shown = useSyncExternalStore(
    (onChange) => qc.getQueryCache().subscribe(onChange),
    () =>
      HYBRID &&
      qc
        .getQueryCache()
        .findAll({ type: 'active' })
        .some((q) => {
          const id = q.queryKey[0] as EndpointId
          return !SHELL_QUERIES.has(id) && isSampleEndpoint(id)
        }),
    () => false
  )
  if (!shown) return null
  return (
    <div className="flex items-center gap-2 border-b border-dashed border-warning/40 bg-warning-soft px-4 py-1.5 text-xs text-warning sm:px-6 lg:px-8" role="note">
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      <span>
        <span className="font-medium">Sample data on this page.</span> <span className="text-fg-muted">It switches to your real data when this feature arrives.</span>
      </span>
    </div>
  )
}
