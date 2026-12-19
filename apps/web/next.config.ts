import type { NextConfig } from 'next'

/**
 * Always a static export: the same build is served by the VPS (behind Caddy) and loaded by the
 * Tauri desktop app (Phase 6). Server-only Next features (API routes, server actions, middleware)
 * therefore cannot be used — all data comes from the NEXORA API.
 */
const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ['@nexora/ui', '@nexora/shared'],
  reactStrictMode: true,
  poweredByHeader: false
}

export default config
