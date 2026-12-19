'use client'

import * as React from 'react'
import type { Preferences } from '@nexora/shared'

/**
 * Appearance is applied on <html> (class "dark", data-accent, data-density) so every screen,
 * dialog, table and chart follows the same tokens. It is cached in localStorage so the first paint
 * is already correct (see THEME_SCRIPT), and saved to the server so it follows the owner across
 * devices.
 */
export const APPEARANCE_KEY = 'nexora.appearance'

export const DEFAULT_PREFERENCES: Preferences = { theme: 'system', accent: 'indigo', sidebar: 'expanded', density: 'comfortable', dashboardRange: '30d' }

/** Inline, before hydration: avoids a light flash for dark-mode users. Keep in sync with applyAppearance. */
export const THEME_SCRIPT = `(function(){try{var p=JSON.parse(localStorage.getItem('${APPEARANCE_KEY}')||'{}');var t=p.theme||'system';var d=t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);var h=document.documentElement;h.classList.toggle('dark',d);h.dataset.accent=p.accent||'indigo';h.dataset.density=p.density||'comfortable';}catch(e){}})();`

export function readCachedPreferences(): Preferences {
  if (typeof window === 'undefined') return DEFAULT_PREFERENCES
  try {
    return { ...DEFAULT_PREFERENCES, ...(JSON.parse(window.localStorage.getItem(APPEARANCE_KEY) ?? '{}') as Partial<Preferences>) }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

export function applyAppearance(p: Preferences): void {
  const html = document.documentElement
  const dark = p.theme === 'dark' || (p.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  html.classList.toggle('dark', dark)
  html.dataset.accent = p.accent
  html.dataset.density = p.density
  window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify(p))
}

interface AppearanceContextValue {
  prefs: Preferences
  /** persist=false applies without saving to the server (used when adopting the server copy). */
  setPrefs: (patch: Partial<Preferences>, opts?: { persist?: boolean }) => void
}

const AppearanceContext = React.createContext<AppearanceContextValue | null>(null)

/* A tiny external store: hydration-safe (defaults on the server, the cached copy in the browser)
   and kept in step across open tabs through the storage event. */
let current: Preferences | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const getSnapshot = () => (current ??= readCachedPreferences())
const getServerSnapshot = () => DEFAULT_PREFERENCES
function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key !== APPEARANCE_KEY) return
    current = readCachedPreferences()
    applyAppearance(current)
    notify()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function AppearanceProvider({ children, onPersist }: { children: React.ReactNode; onPersist?: (p: Preferences) => void }) {
  const prefs = React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  React.useEffect(() => {
    if (prefs.theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyAppearance(prefs)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [prefs])

  const persistRef = React.useRef(onPersist)
  React.useEffect(() => {
    persistRef.current = onPersist
  }, [onPersist])

  const setPrefs = React.useCallback((patch: Partial<Preferences>, opts: { persist?: boolean } = {}) => {
    const next = { ...getSnapshot(), ...patch }
    current = next
    applyAppearance(next)
    notify()
    if (opts.persist !== false) persistRef.current?.(next)
  }, [])

  const value = React.useMemo(() => ({ prefs, setPrefs }), [prefs, setPrefs])
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>
}

export function useAppearance(): AppearanceContextValue {
  const ctx = React.useContext(AppearanceContext)
  if (!ctx) throw new Error('useAppearance must be used inside AppearanceProvider')
  return ctx
}

/** Adopt the server copy (e.g. after signing in on a new device) without echoing it back. */
export function useAdoptServerPreferences(server: Preferences | undefined, adopt: (p: Preferences) => void): void {
  const done = React.useRef(false)
  React.useEffect(() => {
    if (!server || done.current) return
    done.current = true
    const local = readCachedPreferences()
    if (JSON.stringify(local) !== JSON.stringify(server)) adopt(server)
  }, [server, adopt])
}
