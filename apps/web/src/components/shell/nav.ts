import {
  BarChart3,
  Bot,
  FileText,
  Inbox,
  LayoutDashboard,
  Megaphone,
  Plug,
  Settings,
  ShoppingBag,
  Sparkles,
  Workflow,
  type LucideIcon
} from 'lucide-react'

export interface NavItem {
  href: string
  label: string
  icon: LucideIcon
  /** Words the command palette also matches. */
  keywords?: string
  badge?: 'orders' | 'inbox'
}

export const NAV_MAIN: NavItem[] = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard, keywords: 'home overview' },
  { href: '/orders/', label: 'Orders', icon: ShoppingBag, keywords: 'shopify cod confirm', badge: 'orders' },
  { href: '/inbox/', label: 'Inbox', icon: Inbox, keywords: 'whatsapp messenger instagram messages chat', badge: 'inbox' },
  { href: '/ads/', label: 'Ads', icon: Megaphone, keywords: 'meta facebook instagram campaigns' },
  { href: '/analytics/', label: 'Analytics', icon: BarChart3, keywords: 'profit revenue costs expenses insights margin' },
  { href: '/reports/', label: 'Reports', icon: FileText, keywords: 'daily weekly monthly export pdf csv' }
]

export const NAV_AUTOMATE: NavItem[] = [
  { href: '/assistant/', label: 'Assistant', icon: Sparkles, keywords: 'ask question chat ai' },
  { href: '/support/', label: 'AI support', icon: Bot, keywords: 'knowledge faq policies replies' },
  { href: '/automations/', label: 'Automations', icon: Workflow, keywords: 'switches rules history' }
]

export const NAV_BOTTOM: NavItem[] = [
  { href: '/settings/integrations/', label: 'Integrations', icon: Plug, keywords: 'connect api keys shopify meta whatsapp openai gemini claude anthropic' },
  { href: '/settings/', label: 'Settings', icon: Settings, keywords: 'business appearance notifications security' }
]

export const ALL_NAV = [...NAV_MAIN, ...NAV_AUTOMATE, ...NAV_BOTTOM]

export function isActive(pathname: string, href: string): boolean {
  const p = pathname.endsWith('/') ? pathname : `${pathname}/`
  if (href === '/') return p === '/'
  if (href === '/settings/') return p.startsWith('/settings/') && !p.startsWith('/settings/integrations/')
  return p.startsWith(href)
}
