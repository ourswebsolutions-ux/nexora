'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Command } from 'cmdk'
import { Dialog as RDialog } from 'radix-ui'
import { ArrowRight, Hash, Megaphone, Monitor, Moon, Search, Sun } from 'lucide-react'
import { useAppearance } from '@/lib/appearance'
import { ALL_NAV } from './nav'

const itemClass =
  'flex h-9 cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-fg outline-none data-[selected=true]:bg-muted [&_svg]:size-4 [&_svg]:text-fg-subtle'

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter()
  const { setPrefs } = useAppearance()
  const [search, setSearch] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpenChange])

  // Clear the search each time the palette closes.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (!open) setSearch('')
  }

  const run = (fn: () => void) => {
    onOpenChange(false)
    fn()
  }
  const orderNo = search.trim().replace(/^#/, '')
  const looksLikeOrder = /^\d{3,}$/.test(orderNo)

  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in" />
        <RDialog.Content className="fixed left-1/2 top-[14vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-surface shadow-lg data-[state=open]:animate-pop-in focus:outline-none">
          <RDialog.Title className="sr-only">Search and jump to</RDialog.Title>
          <RDialog.Description className="sr-only">Type a page, an action or an order number.</RDialog.Description>
          <Command label="Search and jump to" loop>
            <div className="flex items-center gap-2 border-b border-line px-3.5">
              <Search className="size-4 text-fg-subtle" aria-hidden />
              <Command.Input
                value={search}
                onValueChange={setSearch}
                placeholder="Search pages, actions or an order number…"
                className="h-12 flex-1 bg-transparent text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
              />
            </div>
            <Command.List className="max-h-[360px] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-8 text-center text-[13px] text-fg-muted">Nothing found.</Command.Empty>
              {looksLikeOrder ? (
                <Command.Group heading="Orders" className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle">
                  <Command.Item value={`order ${orderNo}`} className={itemClass} onSelect={() => run(() => router.push(`/orders/?search=${encodeURIComponent(`#${orderNo}`)}`))}>
                    <Hash />
                    Find order #{orderNo}
                  </Command.Item>
                </Command.Group>
              ) : null}
              <Command.Group heading="Go to" className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle">
                {ALL_NAV.map((item) => (
                  <Command.Item key={item.href} value={`${item.label} ${item.keywords ?? ''}`} className={itemClass} onSelect={() => run(() => router.push(item.href))}>
                    <item.icon />
                    {item.label}
                    <ArrowRight className="ml-auto opacity-0 [[data-selected=true]_&]:opacity-100" />
                  </Command.Item>
                ))}
                {[
                  ['Notifications', '/settings/notifications/', 'whatsapp alerts owner'],
                  ['Appearance', '/settings/appearance/', 'theme dark light accent colour'],
                  ['Account & security', '/settings/security/', 'password sessions sign out']
                ].map(([label, href, kw]) => (
                  <Command.Item key={href} value={`${label} ${kw}`} className={itemClass} onSelect={() => run(() => router.push(href!))}>
                    <ArrowRight />
                    {label}
                  </Command.Item>
                ))}
              </Command.Group>
              <Command.Group heading="Actions" className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-fg-subtle">
                <Command.Item value="create new ad campaign" className={itemClass} onSelect={() => run(() => router.push('/ads/new/'))}>
                  <Megaphone />
                  Create an ad
                </Command.Item>
                <Command.Item value="light theme" className={itemClass} onSelect={() => run(() => setPrefs({ theme: 'light' }))}>
                  <Sun />
                  Use light theme
                </Command.Item>
                <Command.Item value="dark theme" className={itemClass} onSelect={() => run(() => setPrefs({ theme: 'dark' }))}>
                  <Moon />
                  Use dark theme
                </Command.Item>
                <Command.Item value="system theme" className={itemClass} onSelect={() => run(() => setPrefs({ theme: 'system' }))}>
                  <Monitor />
                  Match system theme
                </Command.Item>
              </Command.Group>
            </Command.List>
          </Command>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  )
}
