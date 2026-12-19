'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Laptop, Server } from 'lucide-react'
import { ConfirmDialog, Tooltip, cn } from '@nexora/ui'
import { useApi } from '@/lib/api/hooks'
import { openConnectionScreen, useDesktop } from '@/lib/desktop'

export const LOCAL_MODE_NOTE = 'Everything runs on this computer, and only while it is on and awake. When it sleeps or shuts down, nothing runs: no order checks, no replies, no reports.'
export const VPS_MODE_NOTE = 'Runs on your server around the clock, also while this computer is off.'

function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * Where this NEXORA runs. Shown in local mode always (so nobody expects automations to continue
 * once the computer is off), and in the desktop app for the server too, which can be switched.
 */
export function ModeIndicator({ collapsed }: { collapsed?: boolean }) {
  const { data: auth } = useApi('auth.status', {})
  const desktopInfo = useDesktop()
  const mode = auth?.mode
  if (!mode || (mode === 'vps' && !desktopInfo)) return null
  const local = mode === 'local'
  const label = local ? 'This computer' : desktopInfo ? host(desktopInfo.server) : 'Server'
  const Icon = local ? Laptop : Server
  const link = (
    <Link
      href="/settings/system/"
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-xs text-fg-muted transition-colors hover:bg-muted hover:text-fg',
        collapsed && 'justify-center px-0'
      )}
      // Starts with the visible words, so voice control users can say what they see.
      aria-label={`${label} · ${local ? 'only while on' : '24/7'}. ${local ? 'Local mode' : 'Server mode'}: open system status.`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {!collapsed ? (
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-fg">{label}</span>
          <span className="text-fg-subtle"> · {local ? 'only while on' : '24/7'}</span>
        </span>
      ) : null}
    </Link>
  )
  return (
    <Tooltip content={local ? LOCAL_MODE_NOTE : VPS_MODE_NOTE} side="right">
      {link}
    </Tooltip>
  )
}

/** The desktop app's "Switch server…", with the confirmation the change deserves. */
export function SwitchServerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { data: auth } = useApi('auth.status', {})
  const [busy, setBusy] = useState(false)
  const local = auth?.mode === 'local'
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Switch to another NEXORA?"
      description={
        local
          ? 'You’ll go back to the connection screen to pick your server or this computer. The two keep separate data: orders, messages and settings here stay on this computer, and its automations stop whenever the computer is off.'
          : 'You’ll go back to the connection screen to pick another NEXORA. Your server keeps running and its automations carry on; the other NEXORA has its own data and its own sign-in.'
      }
      confirmLabel="Go to connection screen"
      loading={busy}
      onConfirm={() => {
        setBusy(true)
        openConnectionScreen()
      }}
    />
  )
}
