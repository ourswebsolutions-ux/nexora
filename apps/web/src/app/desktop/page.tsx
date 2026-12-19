'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { Laptop, Server } from 'lucide-react'
import { Button, ConfirmDialog, Field, Input, Panel, Skeleton, Switch, cn } from '@nexora/ui'
import { Notice } from '@/components/common'
import { Logo } from '@/components/shell/Sidebar'
import { desktop, inDesktop, type DesktopConfig, type ServerCheck, type ServerMode } from '@/lib/desktop'
import { DEFAULT_LOCAL_URL, normalizeServerUrl } from '@/lib/serverUrl'

/**
 * The desktop app's first screen, bundled inside the app: choose where NEXORA runs, check that it
 * answers, then open it. The app itself is the same web app, served by that NEXORA.
 */

const CHOICES: { mode: ServerMode; title: string; note: string; Icon: typeof Server }[] = [
  { mode: 'vps', title: 'Your server', note: 'Runs around the clock, also while this computer is off. Recommended.', Icon: Server },
  { mode: 'local', title: 'This computer', note: 'Runs only while this computer is on and awake. Nothing happens while it sleeps or is off.', Icon: Laptop }
]

const LABEL: Record<ServerMode, string> = { vps: 'your server', local: 'this computer' }

type Phase = 'loading' | 'connecting' | 'choose'

function ConnectionScreen() {
  const [config, setConfig] = useState<DesktopConfig | null>(null)
  const [mode, setMode] = useState<ServerMode>('vps')
  const [urls, setUrls] = useState<Record<ServerMode, string>>({ vps: '', local: DEFAULT_LOCAL_URL })
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<{ mode: ServerMode; url: string } | null>(null)
  const started = useRef(false)

  const open = async (m: ServerMode, url: string, cfg: DesktopConfig) => {
    const next: DesktopConfig = { ...cfg, active: m, vpsUrl: m === 'vps' ? url : cfg.vpsUrl, localUrl: m === 'local' ? url : cfg.localUrl }
    await desktop('desktop_save_config', { config: next })
    setConfig(next)
    await desktop('desktop_open_server')
  }

  /** Checks that a NEXORA of the expected kind answers there; returns a plain reason when not. */
  const check = async (m: ServerMode, url: string): Promise<string | null> => {
    const r = await desktop<ServerCheck>('desktop_check_server', { url })
    if (!r.ok) return r.error ?? `NEXORA doesn’t answer at ${url}.`
    if (r.mode && r.mode !== m)
      return r.mode === 'local' ? 'That NEXORA runs on a computer in local mode, not on a server. Choose “This computer” for it.' : 'That NEXORA runs on a server. Choose “Your server” for it.'
    return null
  }

  // Start: reconnect to the last choice, unless the owner came here to switch.
  useEffect(() => {
    if (started.current || !inDesktop()) return
    started.current = true
    const choosing = new URLSearchParams(window.location.search).has('choose')
    void (async () => {
      try {
        const cfg = await desktop<DesktopConfig>('desktop_get_config')
        setConfig(cfg)
        setUrls({ vps: cfg.vpsUrl, local: cfg.localUrl || DEFAULT_LOCAL_URL })
        if (cfg.active) setMode(cfg.active)
        const url = cfg.active === 'vps' ? cfg.vpsUrl : cfg.active === 'local' ? cfg.localUrl : ''
        if (!cfg.active || !url || choosing) return setPhase('choose')
        setPhase('connecting')
        const problem = await check(cfg.active, url)
        if (problem) {
          setError(problem)
          return setPhase('choose')
        }
        await open(cfg.active, url, cfg)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        setPhase('choose')
      }
    })()
  }, [])

  const connect = async (m: ServerMode, url: string) => {
    if (!config) return
    setBusy(true)
    setError(null)
    try {
      const problem = await check(m, url)
      if (problem) return setError(problem)
      await open(m, url, config)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const submit = () => {
    const n = normalizeServerUrl(mode, urls[mode])
    if (n.error !== null) return setError(n.error)
    setUrls((u) => ({ ...u, [mode]: n.url }))
    // Changing between the server and this computer changes which data you see: confirm it.
    if (config?.active && config.active !== mode) return setConfirm({ mode, url: n.url })
    void connect(mode, n.url)
  }

  if (phase === 'loading' || phase === 'connecting')
    return (
      <div className="flex flex-col items-center gap-3 text-center" role="status">
        <p className="text-[13px] text-fg-muted">{phase === 'connecting' && config?.active ? `Connecting to ${LABEL[config.active]}…` : 'Starting…'}</p>
        <Skeleton className="h-1.5 w-40" />
      </div>
    )

  return (
    <div>
      <h1 className="text-center text-xl font-semibold tracking-[-0.01em]">Where does your NEXORA run?</h1>
      <p className="mt-1.5 text-center text-[13px] text-fg-muted">You can change this later from the account menu.</p>
      <Panel className="mt-6 p-5">
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div role="radiogroup" aria-label="Where NEXORA runs" className="grid gap-2">
            {CHOICES.map(({ mode: m, title, note, Icon }) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => {
                  setMode(m)
                  setError(null)
                }}
                className={cn(
                  'flex items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
                  mode === m ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'
                )}
              >
                <Icon className={cn('mt-0.5 size-4 shrink-0', mode === m ? 'text-accent' : 'text-fg-subtle')} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-fg">
                    {title}
                    {config?.active === m ? <span className="ml-1.5 text-2xs font-normal text-fg-subtle">last used</span> : null}
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-fg-muted">{note}</span>
                </span>
              </button>
            ))}
          </div>
          <Field
            label={mode === 'vps' ? 'Server address' : 'Address on this computer'}
            htmlFor="server-url"
            hint={mode === 'vps' ? 'The address you open NEXORA at in a browser.' : 'Start NEXORA on this computer first (see the local setup guide). It listens at http://127.0.0.1:4000 unless you changed it.'}
          >
            <Input
              id="server-url"
              value={urls[mode]}
              placeholder={mode === 'vps' ? 'https://nexora.yourshop.com' : DEFAULT_LOCAL_URL}
              onChange={(e) => setUrls((u) => ({ ...u, [mode]: e.target.value }))}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
          </Field>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <Button type="submit" variant="primary" className="w-full" loading={busy}>
            {error ? 'Try again' : 'Connect'}
          </Button>
        </form>
      </Panel>
      {config ? (
        <div className="mt-4 flex items-center justify-between gap-4 px-1">
          <span className="text-xs text-fg-muted">Keep running when the window is closed</span>
          <Switch
            size="sm"
            checked={config.closeToTray}
            label="Keep running when the window is closed"
            onCheckedChange={(v) => {
              const next = { ...config, closeToTray: v }
              setConfig(next)
              void desktop('desktop_save_config', { config: next }).catch(() => setConfig(config))
            }}
          />
        </div>
      ) : null}
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={confirm?.mode === 'local' ? 'Switch to this computer?' : 'Switch to your server?'}
        description={
          confirm?.mode === 'local'
            ? 'NEXORA on this computer has its own data and its own sign-in. Its automations, replies and order checks run only while this computer is on and awake. Your server keeps running separately.'
            : 'Your server has its own data and its own sign-in, and runs around the clock. NEXORA on this computer stays as it is until you switch back.'
        }
        confirmLabel="Switch"
        loading={busy}
        onConfirm={() => {
          const c = confirm
          setConfirm(null)
          if (c) void connect(c.mode, c.url)
        }}
      />
    </div>
  )
}

const noSubscribe = () => () => {}

export default function DesktopPage() {
  // null while rendering the static page; in the window, whether the desktop app is around it.
  const ready = useSyncExternalStore(noSubscribe, inDesktop, () => null)
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-10 sm:py-16">
      <Logo />
      <div className="mt-10 w-full max-w-[420px]">
        {ready === null ? null : ready ? (
          <ConnectionScreen />
        ) : (
          <p className="text-center text-[13px] text-fg-muted">
            This page is for the NEXORA desktop app.{' '}
            <Link href="/" className="font-medium text-accent hover:underline">
              Open NEXORA
            </Link>
          </p>
        )}
      </div>
    </div>
  )
}
