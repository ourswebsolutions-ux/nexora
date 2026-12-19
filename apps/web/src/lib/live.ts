'use client'

import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { SERVER_ENDPOINTS, type EndpointId } from '@nexora/shared'
import { DATA_SOURCE } from './api/client'
import { apiBase } from './api/http'

interface LiveEvent {
  id: string
  type: string
  invalidate: EndpointId[]
}

/** ws(s)://<server>/api/v1/events: the same server as the HTTP API. */
function liveUrl(): string {
  const base = apiBase() || window.location.origin
  return `${base.replace(/^http/, 'ws')}/api/v1/events`
}

/**
 * Keeps open screens current: the server pushes "this changed" events (no data) over a WebSocket
 * and the matching queries refetch. If the connection drops it reconnects with backoff and
 * refreshes everything the server owns, so nothing missed while offline stays stale.
 * Only when a server is in use (not in sample-data-only development).
 */
export function useLiveUpdates(enabled: boolean): void {
  const qc = useQueryClient()
  useEffect(() => {
    if (!enabled || DATA_SOURCE === 'mock') return
    let socket: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | null = null
    let attempts = 0
    let stopped = false

    const refreshServerData = () => {
      void qc.invalidateQueries({ predicate: (q) => SERVER_ENDPOINTS.has(q.queryKey[0] as EndpointId) && q.queryKey[0] !== 'auth.status' })
    }

    const connect = () => {
      if (stopped) return
      socket = new WebSocket(liveUrl())
      socket.onopen = () => {
        if (attempts > 0) refreshServerData()
        attempts = 0
      }
      socket.onmessage = (msg) => {
        try {
          const event = JSON.parse(String(msg.data)) as LiveEvent
          for (const id of event.invalidate ?? []) void qc.invalidateQueries({ queryKey: [id] })
        } catch {
          /* ignore anything that isn't an event */
        }
      }
      socket.onclose = () => {
        socket = null
        if (stopped) return
        // A refused connection may mean the session ended: let the auth check decide.
        if (attempts === 2) void qc.invalidateQueries({ queryKey: ['auth.status'] })
        const delay = Math.min(30_000, 1_000 * 2 ** attempts) + Math.random() * 500
        attempts++
        retry = setTimeout(connect, delay)
      }
    }

    connect()
    return () => {
      stopped = true
      if (retry) clearTimeout(retry)
      socket?.close()
    }
  }, [enabled, qc])
}
