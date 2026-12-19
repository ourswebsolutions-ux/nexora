'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, ChevronsUpDown, LogOut, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, Sun, User } from 'lucide-react'
import { Avatar, Kbd, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tooltip, cn } from '@nexora/ui'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useDesktop } from '@/lib/desktop'
import { useAppearance } from '@/lib/appearance'
import { NAV_AUTOMATE, NAV_BOTTOM, NAV_MAIN, isActive, type NavItem } from './nav'
import { NotificationsButton } from './Notifications'
import { SampleDataBadge } from './SampleData'
import { ModeIndicator, SwitchServerDialog } from './Mode'

export function Logo({ collapsed }: { collapsed?: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <span className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-accent text-accent-fg shadow-sm" aria-hidden>
        <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 12.5V3.5l9 9V3.5" />
        </svg>
      </span>
      {!collapsed ? <span className="text-[13px] font-semibold tracking-[0.08em] text-fg">NEXORA</span> : null}
    </span>
  )
}

function useBadges() {
  const orders = useApi('orders.counts', {}, { refetchInterval: 60_000 })
  const inbox = useApi('inbox.counts', {}, { refetchInterval: 30_000 })
  return {
    orders: (orders.data?.pending ?? 0) + (orders.data?.awaiting_reply ?? 0),
    inbox: inbox.data?.unread ?? 0,
    inboxUrgent: (inbox.data?.needs_human ?? 0) > 0
  }
}

function NavLink({ item, collapsed, count, urgent, onNavigate }: { item: NavItem; collapsed: boolean; count?: number; urgent?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname()
  const active = isActive(pathname, item.href)
  const Icon = item.icon
  const link = (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'group relative flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium transition-colors duration-150',
        active ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-fg-muted hover:bg-muted hover:text-fg',
        collapsed && 'justify-center px-0'
      )}
    >
      <Icon className={cn('size-4 shrink-0', active ? 'text-accent' : 'text-fg-subtle group-hover:text-fg-muted')} aria-hidden />
      {!collapsed ? <span className="truncate">{item.label}</span> : <span className="sr-only">{item.label}</span>}
      {count ? (
        collapsed ? (
          <span className={cn('absolute right-1 top-1 size-1.5 rounded-full', urgent ? 'bg-danger' : 'bg-accent')} aria-label={`${count} waiting`} />
        ) : (
          <span className={cn('ml-auto rounded-md px-1.5 text-2xs font-semibold tabular-nums leading-5', urgent ? 'bg-danger-soft text-danger' : 'bg-muted text-fg-muted')}>{count}</span>
        )
      ) : null}
    </Link>
  )
  return collapsed ? (
    <Tooltip content={item.label} side="right">
      {link}
    </Tooltip>
  ) : (
    link
  )
}

function AccountMenu({ collapsed }: { collapsed: boolean }) {
  const router = useRouter()
  const qc = useQueryClient()
  const { data: auth } = useApi('auth.status', {})
  const { data: business } = useApi('business.get', {})
  const { prefs, setPrefs } = useAppearance()
  const desktopInfo = useDesktop()
  const [switching, setSwitching] = useState(false)
  const logout = useApiMutation('auth.logout', {
    onSuccess: () => {
      // Signed out: the shell unmounts first, then AppShell drops the rest of the cached data, so
      // nothing refetches with the ended session.
      qc.setQueryData(['auth.status', {}], { setupRequired: false, authenticated: false, owner: null, mode: auth?.mode ?? 'vps' })
      router.replace('/login/')
    }
  })
  const name = business?.name ?? 'Your business'
  const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className={cn('flex h-10 w-full min-w-0 items-center gap-2 rounded-lg px-1.5 text-left transition-colors hover:bg-muted', collapsed && 'justify-center px-0')}
            // Expanded, the visible name and email are the button's name (screen readers announce the menu).
            aria-label={collapsed ? 'Account menu' : undefined}
          >
            <Avatar name={name} size={24} className="rounded-md" />
            {!collapsed ? (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-fg">{name}</span>
                  <span className="block truncate text-2xs text-fg-subtle">{auth?.owner?.email}</span>
                </span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
              </>
            ) : null}
          </button>
        </MenuTrigger>
        <MenuContent align="start" className="w-60">
          <MenuLabel>{auth?.owner?.name ?? 'Owner'}</MenuLabel>
          <MenuItem icon={<User />} onSelect={() => router.push('/settings/security/')}>
            Account & security
          </MenuItem>
          <MenuItem icon={<Settings />} onSelect={() => router.push('/settings/')}>
            Settings
          </MenuItem>
          <MenuItem icon={isDark ? <Sun /> : <Moon />} onSelect={() => setPrefs({ theme: isDark ? 'light' : 'dark' })}>
            {isDark ? 'Light theme' : 'Dark theme'}
            {prefs.theme === 'system' ? <span className="ml-auto text-2xs text-fg-subtle">System</span> : null}
          </MenuItem>
          {desktopInfo ? (
            <MenuItem icon={<ArrowLeftRight />} onSelect={() => setSwitching(true)}>
              Switch server…
            </MenuItem>
          ) : null}
          <MenuSeparator />
          <MenuItem icon={<LogOut />} onSelect={() => logout.mutate({})}>
            Sign out
          </MenuItem>
        </MenuContent>
      </Menu>
      <SwitchServerDialog open={switching} onOpenChange={setSwitching} />
    </>
  )
}

export function SidebarContent({ collapsed, onNavigate, onSearch }: { collapsed: boolean; onNavigate?: () => void; onSearch: () => void }) {
  const badges = useBadges()
  const { setPrefs } = useAppearance()
  const section = (items: NavItem[]) =>
    items.map((item) => (
      <NavLink
        key={item.href}
        item={item}
        collapsed={collapsed}
        onNavigate={onNavigate}
        count={item.badge === 'orders' ? badges.orders : item.badge === 'inbox' ? badges.inbox : undefined}
        urgent={item.badge === 'inbox' && badges.inboxUrgent}
      />
    ))

  return (
    <div className="flex h-full flex-col gap-1 px-2.5 pb-2.5 pt-3">
      <div className={cn('flex h-8 items-center px-1.5', collapsed ? 'justify-center px-0' : 'justify-between')}>
        <Logo collapsed={collapsed} />
        {!collapsed ? <NotificationsButton /> : null}
      </div>

      <button
        type="button"
        onClick={onSearch}
        className={cn(
          'mt-2 flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2 text-[13px] text-fg-subtle shadow-sm transition-colors hover:border-line-strong hover:text-fg-muted',
          collapsed && 'justify-center px-0'
        )}
        aria-label={collapsed ? 'Search and jump to' : undefined}
      >
        <Search className="size-3.5 shrink-0" aria-hidden />
        {!collapsed ? (
          <>
            <span className="flex-1 text-left">Search…</span>
            <Kbd>⌘K</Kbd>
          </>
        ) : null}
      </button>

      <nav className="mt-3 flex flex-1 flex-col gap-0.5 overflow-y-auto" aria-label="Main">
        {section(NAV_MAIN)}
        <div className={cn('mb-1 mt-4 px-2 text-2xs font-medium uppercase tracking-wider text-fg-subtle', collapsed && 'sr-only')}>Automate</div>
        {section(NAV_AUTOMATE)}
        <div className="mt-auto flex flex-col gap-0.5 pt-4">{section(NAV_BOTTOM)}</div>
      </nav>

      <SampleDataBadge collapsed={collapsed} />
      <ModeIndicator collapsed={collapsed} />

      <div className="mt-1 flex items-center gap-1 border-t border-line pt-2">
        <div className="min-w-0 flex-1">
          <AccountMenu collapsed={collapsed} />
        </div>
      </div>
      <Tooltip content={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} side="right">
        <button
          type="button"
          onClick={() => setPrefs({ sidebar: collapsed ? 'expanded' : 'collapsed' })}
          className="hidden h-7 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-muted hover:text-fg lg:flex"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
      </Tooltip>
    </div>
  )
}
