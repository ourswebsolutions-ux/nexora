'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { PageHeader, tabClass } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'

const TABS = [
  { href: '/settings/', label: 'General' },
  { href: '/settings/integrations/', label: 'Integrations' },
  { href: '/settings/ai/', label: 'AI & usage' },
  { href: '/settings/notifications/', label: 'Notifications' },
  { href: '/settings/appearance/', label: 'Appearance' },
  { href: '/settings/security/', label: 'Account & security' },
  { href: '/settings/system/', label: 'System' }
]

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const p = pathname.endsWith('/') ? pathname : `${pathname}/`
  return (
    <Page>
      <PageHeader title="Settings" />
      <nav className="mt-5 flex gap-1 overflow-x-auto border-b border-line" aria-label="Settings sections">
        {TABS.map((t) => {
          const active = p === t.href
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? 'page' : undefined}
              className={tabClass(active)}
            >
              {t.label}
            </Link>
          )
        })}
      </nav>
      <div className="mt-6">{children}</div>
    </Page>
  )
}
