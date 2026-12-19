import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SystemStatus } from '@nexora/shared'
import { TooltipProvider } from '@nexora/ui'

const state: { status: unknown } = { status: null }
vi.mock('@/lib/api/hooks', () => ({
  useApi: (id: string) => (id === 'system.status' ? { data: state.status, error: null, isFetching: false, refetch: vi.fn() } : { data: undefined }),
  useApiMutation: () => ({ mutate: vi.fn(), isPending: false })
}))
vi.mock('next/link', () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }))

const { SystemStatusView, size, uptime } = await import('./SystemStatus')

const view = () =>
  render(
    <TooltipProvider>
      <SystemStatusView />
    </TooltipProvider>
  )

const base = {
  version: '1.0.0',
  startedAt: '2026-12-15T08:00:00.000Z',
  checkedAt: '2026-12-15T10:30:00.000Z',
  database: 'ok',
  databaseMs: 3,
  worker: { online: true, lastSeenAt: '2026-12-15T10:29:00.000Z' },
  queues: [{ name: 'messages', waiting: 2, running: 1, failed: 0, completed: 40 }]
}

describe('system status page', () => {
  beforeEach(() => {
    state.status = null
  })

  it('formats uptime and sizes', () => {
    expect(uptime(base.startedAt, base.checkedAt)).toBe('2 h 30 min')
    expect(uptime(null, base.checkedAt)).toBe('—')
    expect(size(512)).toBe('512 B')
    expect(size(3 * 1024 ** 2)).toBe('3.0 MB')
  })

  it('says plainly that local mode stops when the computer is off', () => {
    state.status = SystemStatus.parse({
      ...base,
      mode: 'local',
      web: { state: 'ok', detail: 'Served by this server.' },
      webhooks: { state: 'none', address: null, detail: 'Local mode: Shopify is checked every few minutes instead.' }
    })
    view()
    expect(screen.getByText('Running on this computer')).toBeInTheDocument()
    expect(screen.getByText(/only while it is on and awake/)).toBeInTheDocument()
    expect(screen.getByText('Customer messages')).toBeInTheDocument()
    expect(screen.getByText(/No backup has run here yet/)).toBeInTheDocument()
  })

  it('reports problems on a server in words, without the desktop panel in a browser', () => {
    state.status = SystemStatus.parse({
      ...base,
      mode: 'vps',
      worker: { online: false, lastSeenAt: '2026-12-15T09:00:00.000Z' },
      integrations: { connected: 2, problems: [{ kind: 'shopify', name: 'Shopify', error: 'The access token was refused.' }] },
      backup: { at: '2026-12-13T03:15:00.000Z', ok: true, detail: '', bytes: 2048 }
    })
    view()
    expect(screen.getByText('Running on your server')).toBeInTheDocument()
    expect(screen.getByText(/Not running since/)).toBeInTheDocument()
    expect(screen.getByText(/The access token was refused/)).toBeInTheDocument()
    expect(screen.getByText(/more than a day ago/)).toBeInTheDocument()
    expect(screen.queryByText('Desktop app')).not.toBeInTheDocument()
  })
})
