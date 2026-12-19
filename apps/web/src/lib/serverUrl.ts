import type { ServerMode } from './desktop'

/** The default address of NEXORA on this computer (infra/scripts/local.sh). */
export const DEFAULT_LOCAL_URL = 'http://127.0.0.1:4000'

const isLoopback = (host: string): boolean => {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(h) || h === '::1'
}

/**
 * Checks an address typed on the desktop connection screen and reduces it to its origin.
 * The server (a VPS) must use https; this computer is reached at its own loopback address, the
 * only place NEXORA allows plain http. The desktop app repeats these checks in Rust.
 */
export function normalizeServerUrl(mode: ServerMode, raw: string): { url: string; error: null } | { url: null; error: string } {
  let text = raw.trim()
  if (!text) return { url: null, error: mode === 'vps' ? 'Enter your server’s address, e.g. https://nexora.yourshop.com' : 'Enter the address, e.g. http://127.0.0.1:4000' }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `${mode === 'vps' ? 'https' : 'http'}://${text}`
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return { url: null, error: 'That doesn’t look like a web address.' }
  }
  if (u.username || u.password) return { url: null, error: 'Leave the user name and password out of the address; you sign in on the next screen.' }
  if (mode === 'vps') {
    if (u.protocol !== 'https:') return { url: null, error: 'Your server must use https:// so your sign-in and data are encrypted.' }
    if (isLoopback(u.hostname)) return { url: null, error: 'That is this computer’s own address. Choose “This computer” for it.' }
  } else {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: null, error: 'Use an http:// address.' }
    if (!isLoopback(u.hostname)) return { url: null, error: 'Local mode only connects to this computer (127.0.0.1 or localhost). For a server, choose “Your server”.' }
  }
  return { url: u.origin, error: null }
}
