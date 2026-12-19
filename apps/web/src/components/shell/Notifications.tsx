'use client'

import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Bell, BellOff, CreditCard, Megaphone, MessageCircle, Package, Plug, ShoppingBag, Sunrise, Workflow } from 'lucide-react'
import type { OwnerEvent } from '@nexora/shared'
import { Button, EmptyState, Popover, PopoverClose, PopoverContent, PopoverTrigger, Skeleton, cn } from '@nexora/ui'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { notifyDesktop } from '@/lib/desktop'
import { useFormat } from '@/lib/format'

const ICON: Record<OwnerEvent, typeof Bell> = {
  new_order: ShoppingBag,
  payment_received: CreditCard,
  order_cancelled: ShoppingBag,
  order_confirmed: ShoppingBag,
  suspicious_order: AlertTriangle,
  confirmation_failed: AlertTriangle,
  new_inquiry: MessageCircle,
  spend_alert: Megaphone,
  poor_campaign: Megaphone,
  low_inventory: Package,
  daily_summary: Sunrise,
  automation_error: AlertTriangle,
  integration_problem: Plug,
  workflow_alert: Workflow
}

export function NotificationsButton() {
  const router = useRouter()
  const fmt = useFormat()
  const feed = useApi('notifications.feed', {}, { refetchInterval: 60_000 })
  const markAll = useApiMutation('notifications.markAllRead', { invalidates: ['notifications.feed'], silent: true })
  const unread = feed.data?.filter((n) => !n.read).length ?? 0

  // In the desktop app, new unread notifications also appear as system notifications while the
  // window is in the background. Ones that were already there when the app opened don't.
  const seen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!feed.data) return
    if (!seen.current) {
      seen.current = new Set(feed.data.map((n) => n.id))
      return
    }
    for (const n of feed.data) {
      if (seen.current.has(n.id)) continue
      seen.current.add(n.id)
      if (!n.read) notifyDesktop(n.title, n.body)
    }
  }, [feed.data])

  return (
    <Popover onOpenChange={(open) => !open && unread > 0 && markAll.mutate({})}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative grid size-7 place-items-center rounded-lg text-fg-subtle transition-colors hover:bg-muted hover:text-fg"
          aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        >
          <Bell className="size-4" />
          {unread ? <span className="absolute right-1 top-1 size-2 rounded-full bg-accent ring-2 ring-canvas" /> : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(380px,calc(100vw-24px))]">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <p className="text-[13px] font-semibold">Notifications</p>
          <PopoverClose asChild>
            <Button size="sm" variant="ghost" onClick={() => router.push('/settings/notifications/')}>
              Settings
            </Button>
          </PopoverClose>
        </div>
        <div className="max-h-[420px] overflow-y-auto p-1.5">
          {feed.isLoading ? (
            <div className="space-y-2 p-2">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : feed.data?.length ? (
            feed.data.map((n) => {
              const Icon = ICON[n.event]
              return (
                <PopoverClose asChild key={n.id}>
                  <button
                    type="button"
                    onClick={() => n.href && router.push(n.href)}
                    className="flex w-full gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted"
                  >
                    <span className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg', n.read ? 'bg-muted text-fg-subtle' : 'bg-accent-soft text-accent')}>
                      <Icon className="size-3.5" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate text-[13px]', n.read ? 'text-fg-muted' : 'font-medium text-fg')}>{n.title}</span>
                      <span className="block truncate text-xs text-fg-subtle">{n.body}</span>
                    </span>
                    <span className="shrink-0 text-2xs text-fg-subtle">{fmt.relative(n.at)}</span>
                  </button>
                </PopoverClose>
              )
            })
          ) : (
            <EmptyState compact icon={<BellOff />} title="You’re all caught up" description="Important events will appear here." />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
