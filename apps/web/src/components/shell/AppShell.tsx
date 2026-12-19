'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { Dialog as RDialog } from 'radix-ui'
import { Loader2, Menu as MenuIcon } from 'lucide-react'
import { cn } from '@nexora/ui'
import { useApi } from '@/lib/api/hooks'
import { ApiError, errorMessage } from '@/lib/api/types'
import { useAdoptServerPreferences, useAppearance } from '@/lib/appearance'
import { useLiveUpdates } from '@/lib/live'
import { CommandPalette } from './CommandPalette'
import { NotificationsButton } from './Notifications'
import { SampleDataNotice } from './SampleData'
import { Logo, SidebarContent } from './Sidebar'

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-4">
        <Logo />
        <Loader2 className="size-4 animate-spin text-fg-subtle" aria-label="Loading" />
      </div>
    </div>
  )
}

/** Sends visitors to first-run setup or sign-in, and renders the app only for the signed-in owner. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  // While the server can't be reached, check again every 10 seconds (the message below promises it).
  const auth = useApi('auth.status', {}, { staleTime: 60_000, refetchInterval: (q) => (q.state.status === 'error' ? 10_000 : false) })
  const signedIn = !!auth.data?.authenticated
  const { prefs, setPrefs } = useAppearance()
  const serverPrefs = useApi('preferences.get', {}, { enabled: signedIn, staleTime: Infinity })
  useAdoptServerPreferences(serverPrefs.data, (p) => setPrefs(p, { persist: false }))
  useLiveUpdates(signedIn)

  const [paletteOpen, setPaletteOpen] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  // Once signed out (or the session ended), forget the previous session's data. Runs after the
  // signed-in screens have unmounted, so nothing refetches into a 401.
  const qc = useQueryClient()
  const signedOut = !!auth.data && !auth.data.authenticated
  useEffect(() => {
    if (signedOut) qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth.status' })
  }, [signedOut, qc])

  useEffect(() => {
    if (!auth.data) return
    if (auth.data.setupRequired) router.replace('/setup/')
    else if (!auth.data.authenticated) router.replace(`/login/?next=${encodeURIComponent(pathname)}`)
  }, [auth.data, router, pathname])

  // Close the mobile menu after navigating (adjusting state during render, not in an effect).
  const [menuPath, setMenuPath] = useState(pathname)
  if (menuPath !== pathname) {
    setMenuPath(pathname)
    setMobileOpen(false)
  }

  if (auth.isError && !auth.data) {
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center">
        <div className="max-w-sm">
          <Logo />
          {auth.error instanceof ApiError && auth.error.status === 503 ? (
            <>
              <p className="mt-6 text-sm font-semibold">Your NEXORA server is having trouble</p>
              <p className="mt-1 text-[13px] text-fg-muted">{errorMessage(auth.error)}</p>
            </>
          ) : (
            <>
              <p className="mt-6 text-sm font-semibold">Can’t reach your NEXORA server</p>
              <p className="mt-1 text-[13px] text-fg-muted">Check your internet connection. NEXORA will keep trying.</p>
            </>
          )}
        </div>
      </div>
    )
  }
  if (!signedIn) return <Splash />

  const collapsed = prefs.sidebar === 'collapsed'
  return (
    <div className="flex min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2 focus:shadow-md">
        Skip to content
      </a>
      <aside
        className={cn('sticky top-0 hidden h-dvh shrink-0 border-r border-line bg-canvas transition-[width] duration-200 lg:block', collapsed ? 'w-[60px]' : 'w-[236px]')}
        aria-label="Sidebar"
      >
        <SidebarContent collapsed={collapsed} onSearch={() => setPaletteOpen(true)} />
      </aside>

      <RDialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <RDialog.Portal>
          <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in lg:hidden" />
          <RDialog.Content className="fixed inset-y-0 left-0 z-50 w-[260px] border-r border-line bg-canvas shadow-lg focus:outline-none lg:hidden">
            <RDialog.Title className="sr-only">Navigation</RDialog.Title>
            <RDialog.Description className="sr-only">Main navigation</RDialog.Description>
            <SidebarContent collapsed={false} onNavigate={() => setMobileOpen(false)} onSearch={() => (setMobileOpen(false), setPaletteOpen(true))} />
          </RDialog.Content>
        </RDialog.Portal>
      </RDialog.Root>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-line bg-canvas/90 px-3 backdrop-blur lg:hidden">
          <button type="button" onClick={() => setMobileOpen(true)} className="grid size-8 place-items-center rounded-lg text-fg-muted hover:bg-muted" aria-label="Open navigation">
            <MenuIcon className="size-4.5" />
          </button>
          <Logo />
          <div className="ml-auto">
            <NotificationsButton />
          </div>
        </header>
        <main id="main" className="min-w-0 flex-1">
          <SampleDataNotice />
          {children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  )
}

/** Standard page width and padding. Every screen uses it, so layouts line up. */
export function Page({ children, className, width = 'default' }: { children: React.ReactNode; className?: string; width?: 'default' | 'narrow' | 'full' }) {
  return (
    <div className={cn('mx-auto w-full px-4 py-6 sm:px-6 lg:px-8 lg:py-8', width === 'narrow' ? 'max-w-3xl' : width === 'full' ? 'max-w-none' : 'max-w-[1240px]', className)}>
      {children}
    </div>
  )
}
