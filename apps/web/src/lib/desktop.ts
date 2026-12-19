'use client'

import { useEffect, useState } from 'react'

/**
 * The bridge to the NEXORA desktop app (apps/desktop, Tauri). The same web app runs in a browser and
 * in the desktop window; only there does `window.__TAURI_INTERNALS__` exist. The desktop app grants
 * the server's pages just four commands: its info, a notification, the close-to-tray setting and
 * the way back to the connection screen. Nothing here gives the page more than a browser tab has;
 * the connection screen (/desktop/, bundled in the app) has a few more to pick the server.
 */

export type ServerMode = 'vps' | 'local'

export interface DesktopInfo {
  version: string
  /** The mode the owner chose for this server in the desktop app. */
  mode: ServerMode | null
  /** The server's address, e.g. https://nexora.example.com or http://127.0.0.1:4000 */
  server: string
  os: string
  closeToTray: boolean
  /** A downloaded (and signature-checked) update's version; it installs when NEXORA quits. */
  updateReady: string | null
}

export interface ServerCheck {
  ok: boolean
  /** The mode the server reports about itself, when it answered as a NEXORA server. */
  mode: ServerMode | null
  /** Plain-language reason when it isn't reachable. */
  error: string | null
}

export interface DesktopConfig {
  active: ServerMode | null
  vpsUrl: string
  localUrl: string
  closeToTray: boolean
}

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
}

function internals(): TauriInternals | null {
  if (typeof window === 'undefined') return null
  return ((window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__ ?? null) as TauriInternals | null
}

export const inDesktop = (): boolean => internals() !== null

export async function desktop<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const t = internals()
  if (!t) throw new Error('This only works in the NEXORA desktop app.')
  return (await t.invoke(cmd, args)) as T
}

/** The desktop app's info, or null in a browser. */
export function useDesktop(): DesktopInfo | null {
  const [info, setInfo] = useState<DesktopInfo | null>(null)
  useEffect(() => {
    if (!inDesktop()) return
    let live = true
    desktop<DesktopInfo>('desktop_info')
      .then((i) => live && setInfo(i))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  return info
}

/** A system notification, only in the desktop app and only while the window isn't in front. */
export function notifyDesktop(title: string, body: string): void {
  if (!inDesktop() || (document.visibilityState === 'visible' && document.hasFocus())) return
  void desktop('desktop_notify', { title: title.slice(0, 120), body: body.slice(0, 300) }).catch(() => {})
}

/** Back to the desktop app's connection screen (to switch between the VPS and this computer). */
export function openConnectionScreen(): void {
  void desktop('desktop_switch_server').catch(() => {})
}
