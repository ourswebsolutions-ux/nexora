import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'

/**
 * Content Security Policy for the web app. Caddy sends the same policy on a VPS
 * (infra/docker/Caddyfile; a test keeps the two in step). The static export needs inline scripts
 * for its start-up data. Pictures and videos may come from the store's and Meta's https CDNs.
 * `ipc:` and `http://ipc.localhost` are the desktop app's bridge (Tauri) and mean nothing elsewhere.
 */
export function webCsp(publicUrl: string): string {
  const origin = new URL(publicUrl)
  const ws = `${origin.protocol === 'https:' ? 'wss' : 'ws'}://${origin.host}`
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ${ws} ipc: http://ipc.localhost`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
  ].join('; ')
}

/**
 * Serves the built web app (apps/web/out) from the api, for local mode where there is no Caddy.
 * Like the Caddyfile: /orders/ → orders/index.html, unknown pages → 404.html, hashed assets cached
 * for a year, everything else revalidated. Never answers under /api.
 */
export function serveWeb(dir: string, publicUrl: string) {
  const root = path.resolve(dir)
  if (!existsSync(path.join(root, 'index.html'))) throw new Error(`WEB_DIR has no index.html: ${root}. Build the web app first (npm run build -w @nexora/web).`)
  const csp = webCsp(publicUrl)
  const headers = (res: Response) => {
    res.setHeader('Content-Security-Policy', csp)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  }
  const files = express.static(root, {
    index: ['index.html'],
    redirect: true,
    dotfiles: 'ignore',
    fallthrough: true,
    setHeaders: (res, file) => {
      headers(res as Response)
      res.setHeader('Cache-Control', file.includes(`${path.sep}_next${path.sep}static${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache')
    }
  })
  const notFound = path.join(root, '404.html')
  return (req: Request, res: Response, next: NextFunction) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path === '/api' || req.path.startsWith('/api/')) return next()
    files(req, res, () => {
      // /orders (no slash) → orders.html when the export has one; otherwise the 404 page.
      const html = path.join(root, `${path.normalize(decodeURIComponent(req.path)).replace(/\/$/, '')}.html`)
      if (html.startsWith(root + path.sep) && existsSync(html) && statSync(html).isFile()) {
        headers(res)
        res.setHeader('Cache-Control', 'no-cache')
        return res.sendFile(html)
      }
      headers(res)
      res.status(404).setHeader('Cache-Control', 'no-cache')
      return existsSync(notFound) ? res.sendFile(notFound) : res.type('text').send('Not found')
    })
  }
}
