'use client'

import { useId, useSyncExternalStore, type ComponentType, type SVGProps } from 'react'
import { useRouter } from 'next/navigation'
import { ListChecks, TrendingUp, UserRound } from 'lucide-react'
import type { AiProvider, DashboardSummary } from '@nexora/shared'
import { Panel, PanelHeader, cn } from '@nexora/ui'
import { useConnected } from '@/components/common'
import { BRAND_LOGOS, type BrandLogoName } from '@/features/integrations/brand-logos'
import { useApi } from '@/lib/api/hooks'
import type { Formatters } from '@/lib/format'

/**
 * How NEXORA's work moves, step by step, with the real figures of the chosen period. A line only
 * moves while that part is really working: both steps connected and, for the steps NEXORA does
 * itself, the background service reporting in. Nothing here is simulated.
 */

type NodeId = 'ads' | 'store' | 'confirm' | 'chat' | 'ai' | 'you' | 'results'
interface FlowNode {
  id: NodeId
  x: number
  y: number
  label: string
  value: string
  color: string
  logo?: BrandLogoName
  Icon?: ComponentType<SVGProps<SVGSVGElement>>
  active: boolean
  href: string
}
interface Edge {
  from: NodeId
  to: NodeId
  /** SVG path between the two circles. */
  d: string
  /** Done by NEXORA's background service (not by the customer or Meta). */
  byNexora: boolean
  label?: { x: number; y: number; text: string }
}

const R = 24
const ROW = 150
/** The owner's step, below the AI. */
const YOU = 245

const EDGES: Edge[] = [
  { from: 'ads', to: 'store', d: `M ${80 + R} ${ROW} H ${230 - R - 4}`, byNexora: false },
  { from: 'store', to: 'confirm', d: `M ${230 + R} ${ROW} H ${380 - R - 4}`, byNexora: true },
  { from: 'confirm', to: 'chat', d: `M ${380 + R} ${ROW} H ${530 - R - 4}`, byNexora: true },
  { from: 'chat', to: 'ai', d: `M ${530 + R} ${ROW} H ${680 - R - 4}`, byNexora: true },
  { from: 'ai', to: 'results', d: `M ${680 + R} ${ROW} H ${850 - R - 4}`, byNexora: true },
  // When the AI isn't sure, the conversation goes to the owner, who answers; then it carries on.
  { from: 'ai', to: 'you', d: `M 680 ${ROW + R} V ${YOU - R - 4}`, byNexora: true },
  { from: 'you', to: 'chat', d: `M ${680 - R} ${YOU} H 530 V ${ROW + R + 4}`, byNexora: false, label: { x: 593, y: YOU - 8, text: 'You answer' } },
  // Results feed the next ads: suggestions and reports.
  { from: 'results', to: 'ads', d: `M ${850 + R} ${ROW} H 905 V 34 H 40 V ${ROW} H ${80 - R - 4}`, byNexora: true, label: { x: 472, y: 26, text: 'Results improve your next ads' } }
]

const AI_LOGO: Record<AiProvider, BrandLogoName> = { openai: 'openai', gemini: 'gemini', claude: 'claude' }

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(prefers-reduced-motion: reduce)')
      m.addEventListener('change', cb)
      return () => m.removeEventListener('change', cb)
    },
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    () => true
  )
}

export function WorkFlow({ s, fmt }: { s: DashboardSummary; fmt: Formatters }) {
  const router = useRouter()
  const c = useConnected()
  const overview = useApi('automations.overview', {}, { refetchInterval: 30_000 })
  const reduced = useReducedMotion()
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const workerOnline = overview.data?.workerOnline ?? false

  const messaging = c.any('wa_baileys', 'wa_cloud', 'messenger', 'instagram')
  const aiKind = (['openai', 'gemini', 'claude'] as const).find((k) => c.has(k)) ?? null
  const messages = s.messages.whatsapp + s.messages.messenger + s.messages.instagram
  const off = 'Not connected'

  const nodes: FlowNode[] = [
    { id: 'ads', x: 80, y: ROW, label: 'Ads', value: s.sources.meta ? `${s.activeCampaigns} running` : off, color: '#0866ff', logo: 'meta', active: s.sources.meta, href: '/ads/' },
    { id: 'store', x: 230, y: ROW, label: 'New orders', value: s.sources.shopify ? fmt.number(s.orders.total.value) : off, color: '#5e8e3e', logo: 'shopify', active: s.sources.shopify, href: '/orders/' },
    {
      id: 'confirm',
      x: 380,
      y: ROW,
      label: 'Order check',
      value: s.sources.shopify ? `${fmt.number(s.orders.confirmed)} confirmed` : off,
      color: 'var(--accent)',
      Icon: ListChecks,
      active: s.sources.shopify && messaging && s.automations.enabled > 0,
      href: '/automations/'
    },
    { id: 'chat', x: 530, y: ROW, label: 'Customer chats', value: messaging ? `${fmt.number(messages)} messages` : off, color: '#1f9d55', logo: 'whatsapp', active: messaging, href: '/inbox/' },
    {
      id: 'ai',
      x: 680,
      y: ROW,
      label: 'AI replies',
      value: aiKind ? (s.support.aiResolvedPct === null ? 'Ready' : `${Math.round(s.support.aiResolvedPct)}% by AI`) : off,
      color: '#d97757',
      logo: aiKind ? AI_LOGO[aiKind] : 'openai',
      active: aiKind !== null && messaging,
      href: '/support/'
    },
    { id: 'you', x: 680, y: YOU, label: 'Needs you', value: s.support.needsHuman ? `${s.support.needsHuman} waiting` : 'Nobody waiting', color: 'var(--warning)', Icon: UserRound, active: true, href: '/inbox/' },
    { id: 'results', x: 850, y: ROW, label: 'Profit & reports', value: s.sources.shopify ? fmt.money(s.revenue.value, { compact: true }) : off, color: 'var(--success)', Icon: TrendingUp, active: s.sources.shopify, href: '/analytics/' }
  ]
  const byId = new Map(nodes.map((n) => [n.id, n]))
  // A line moves only when there is real work on it in this period, not just because both ends are connected.
  const busy: Record<string, boolean> = {
    'ads-store': s.activeCampaigns > 0,
    'store-confirm': s.orders.total.value > 0,
    'confirm-chat': s.orders.total.value > 0,
    'chat-ai': messages > 0,
    'ai-results': messages > 0,
    'ai-you': s.support.needsHuman > 0,
    'you-chat': s.support.needsHuman > 0,
    'results-ads': s.sources.meta && s.orders.total.value > 0
  }
  const moving = (e: Edge) => byId.get(e.from)!.active && byId.get(e.to)!.active && (!e.byNexora || workerOnline) && (busy[`${e.from}-${e.to}`] ?? false)
  const anyMoving = EDGES.some(moving)

  return (
    <Panel className="mt-4">
      <PanelHeader
        title="How NEXORA is working"
        description="Moving lines show work happening now. Select a step to open it."
        actions={
          overview.data ? (
            <span className={cn('flex items-center gap-1.5 text-xs font-medium', workerOnline ? 'text-success' : 'text-warning')}>
              <span className="relative flex size-2">
                {workerOnline && !reduced ? <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-60" /> : null}
                <span className="relative inline-flex size-2 rounded-full bg-current" />
              </span>
              {workerOnline ? 'Working' : (
                <>
                  Paused<span className="max-sm:hidden">: background service is off</span>
                </>
              )}
            </span>
          ) : null
        }
      />
      {/* Phones: the same steps as a list, top to bottom. */}
      <ol className="px-4 pb-4 sm:hidden">
        {nodes.map((n, i) => {
          const next = EDGES.find((e) => e.from === n.id)
          const on = next ? moving(next) : false
          return (
            <li key={n.id} className="relative flex gap-3 pb-3 last:pb-0">
              {i < nodes.length - 1 ? <span className={cn('absolute left-[17px] top-9 bottom-0 w-px', on ? 'bg-fg-muted' : 'bg-line-strong')} aria-hidden /> : null}
              <button type="button" onClick={() => router.push(n.href)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left">
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-full ring-2', n.active ? 'bg-surface' : 'bg-muted opacity-60')} style={{ ['--tw-ring-color' as string]: n.active ? n.color : 'var(--line-strong)' }} aria-hidden>
                  {n.logo ? (
                    <svg viewBox={BRAND_LOGOS[n.logo].viewBox} fill="var(--fg)" className="size-[18px]" dangerouslySetInnerHTML={{ __html: BRAND_LOGOS[n.logo].body.replaceAll('{id}', `${uid}-m-${n.id}`) }} />
                  ) : n.Icon ? (
                    <n.Icon width={17} height={17} stroke={n.active ? n.color : 'var(--fg-subtle)'} strokeWidth={2} />
                  ) : null}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-fg">{n.label}</span>
                  <span className={cn('block text-xs tabular-nums', n.active ? 'text-fg-muted' : 'text-fg-subtle')}>{n.value}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      <div className="overflow-x-auto px-2 pb-3 max-sm:hidden">
        <svg viewBox="0 0 930 320" className="mx-auto block w-full min-w-[720px] max-w-[1000px]" role="group" aria-label="How NEXORA is working, step by step">
          <defs>
            <marker id={`${uid}-arrow`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--line-strong)" />
            </marker>
            <marker id={`${uid}-arrow-on`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--fg-muted)" />
            </marker>
            <style>{`
              @keyframes ${uid}-flow { to { stroke-dashoffset: -24; } }
              @keyframes ${uid}-pulse { 0% { opacity: .45; r: ${R + 2}px; } 100% { opacity: 0; r: ${R + 12}px; } }
              .${uid}-moving { stroke-dasharray: 7 5; animation: ${uid}-flow 1.1s linear infinite; }
              .${uid}-ring { animation: ${uid}-pulse 2.4s ease-out infinite; }
            `}</style>
          </defs>

          {/* The owner's handover sits in its own area, like a loop the AI can't close alone. */}
          <rect x="610" y={YOU - 36} width="140" height="104" rx="10" fill="var(--subtle)" stroke="var(--line)" strokeDasharray="4 4" />

          {EDGES.map((e) => {
            const on = moving(e)
            return (
              <g key={`${e.from}-${e.to}`}>
                <path
                  d={e.d}
                  fill="none"
                  stroke={on ? 'var(--fg-muted)' : 'var(--line-strong)'}
                  strokeWidth={on ? 2 : 1.5}
                  strokeLinejoin="round"
                  markerEnd={`url(#${uid}-arrow${on ? '-on' : ''})`}
                  className={on && !reduced ? `${uid}-moving` : undefined}
                  strokeDasharray={on ? undefined : '3 5'}
                />
                {on && !reduced ? (
                  <circle r="3.5" fill="var(--accent)">
                    <animateMotion dur={e.from === 'results' ? '4.5s' : '2.2s'} repeatCount="indefinite" path={e.d} />
                  </circle>
                ) : null}
                {e.label ? (
                  <text x={e.label.x} y={e.label.y} textAnchor="middle" stroke="var(--surface)" strokeWidth="4" paintOrder="stroke" className="fill-fg-subtle text-[11px]">
                    {e.label.text}
                  </text>
                ) : null}
              </g>
            )
          })}

          {nodes.map((n, i) => (
            <a
              key={n.id}
              href={n.href}
              onClick={(ev) => {
                ev.preventDefault()
                router.push(n.href)
              }}
              className="group cursor-pointer outline-none"
            >
              {n.active && workerOnline && !reduced && anyMoving ? <circle cx={n.x} cy={n.y} r={R} fill="none" stroke={n.color} strokeWidth="2" className={`${uid}-ring`} style={{ animationDelay: `${i * 0.3}s` }} /> : null}
              <circle
                cx={n.x}
                cy={n.y}
                r={R}
                fill={n.active ? `color-mix(in oklab, ${n.color} 12%, var(--surface))` : 'var(--muted)'}
                stroke={n.active ? n.color : 'var(--line-strong)'}
                strokeWidth={n.active ? 2 : 1.5}
                strokeDasharray={n.active ? undefined : '3 4'}
                className="transition-[stroke-width] group-hover:stroke-[3] group-focus-visible:stroke-[3]"
              />
              <g opacity={n.active ? 1 : 0.45}>
                {n.logo ? (
                  <svg x={n.x - 11} y={n.y - 11} width="22" height="22" viewBox={BRAND_LOGOS[n.logo].viewBox} fill="var(--fg)" dangerouslySetInnerHTML={{ __html: BRAND_LOGOS[n.logo].body.replaceAll('{id}', `${uid}-${n.id}`) }} />
                ) : n.Icon ? (
                  <n.Icon x={n.x - 10} y={n.y - 10} width={20} height={20} stroke={n.active ? n.color : 'var(--fg-subtle)'} strokeWidth={2} />
                ) : null}
              </g>
              <text x={n.x} y={n.id === 'you' ? n.y + R + 18 : n.y - R - 24} textAnchor="middle" stroke={n.id === 'you' ? 'var(--subtle)' : 'var(--surface)'} strokeWidth="5" paintOrder="stroke" strokeLinejoin="round" className="fill-fg text-[12.5px] font-medium">
                {n.label}
              </text>
              <text x={n.x} y={n.id === 'you' ? n.y + R + 34 : n.y - R - 9} textAnchor="middle" stroke={n.id === 'you' ? 'var(--subtle)' : 'var(--surface)'} strokeWidth="5" paintOrder="stroke" strokeLinejoin="round" className={cn('text-[11.5px] tabular-nums', n.active ? 'fill-fg-muted' : 'fill-fg-subtle')}>
                {n.value}
              </text>
            </a>
          ))}
        </svg>
      </div>
    </Panel>
  )
}
