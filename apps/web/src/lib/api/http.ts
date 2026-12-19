import { buildPath, contract, type EndpointId, type InputOf, type OutputOf } from '@nexora/shared'
import { ApiError, type Transport } from './types'

/** A file the server serves (e.g. an uploaded ad photo): server paths get the server's address. */
export function serverFileUrl(url: string): string {
  return url.startsWith('/api/') ? `${apiBase()}${url}` : url
}

/**
 * Where the API lives: the same origin as the page. On a server Caddy serves the app and proxies
 * /api; in local mode the api serves the app; the desktop app opens the server's own address
 * (Phase 6). Developers may point a dev build elsewhere with NEXT_PUBLIC_API_URL.
 */
export function apiBase(): string {
  const fromEnv = process.env.NEXT_PUBLIC_API_URL
  return fromEnv ? fromEnv.replace(/\/$/, '') : ''
}

function toQuery(rest: Record<string, unknown>): string {
  const params = new URLSearchParams()
  const add = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return
    if (typeof value === 'object') params.set(key, JSON.stringify(value))
    else params.set(key, String(value))
  }
  for (const [k, v] of Object.entries(rest)) add(k, v)
  const s = params.toString()
  return s ? `?${s}` : ''
}

/** The server's error body: { error: { code, message, fieldErrors, requestId } }. */
async function readError(res: Response): Promise<ApiError> {
  let message = 'Something went wrong on the server. Please try again.'
  let fieldErrors: Record<string, string> = {}
  let code = ''
  try {
    const body = (await res.json()) as { error?: { code?: unknown; message?: unknown; fieldErrors?: unknown } }
    const e = body.error
    if (e && typeof e.message === 'string') message = e.message
    if (e && typeof e.code === 'string') code = e.code
    if (e?.fieldErrors && typeof e.fieldErrors === 'object') fieldErrors = e.fieldErrors as Record<string, string>
  } catch {
    /* non-JSON error body (e.g. a proxy page): keep the generic message */
  }
  if (res.status === 401) message = 'Your session has ended. Please sign in again.'
  if (res.status === 429 && !code) message = 'Too many attempts. Please wait a moment and try again.'
  return new ApiError(message, res.status, fieldErrors, code)
}

export const httpTransport: Transport = {
  kind: 'http',
  async call<K extends EndpointId>(id: K, input: InputOf<K>): Promise<OutputOf<K>> {
    const endpoint = contract[id]
    const parsed = endpoint.input.parse(input) as Record<string, unknown>
    const { path, rest } = buildPath(endpoint.path, parsed)
    const url = `${apiBase()}/api/v1${path}`

    let init: RequestInit = { method: endpoint.method, credentials: 'include', headers: { Accept: 'application/json' } }
    let target = url
    if (endpoint.kind === 'upload') {
      const form = new FormData()
      for (const [k, v] of Object.entries(rest)) form.append(k, v as Blob)
      init = { ...init, body: form }
    } else if (endpoint.method === 'GET' || endpoint.method === 'DELETE') {
      target = url + toQuery(rest)
    } else {
      init = { ...init, headers: { ...init.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(rest) }
    }

    let res: Response
    try {
      res = await fetch(target, init)
    } catch {
      throw new ApiError('Can’t reach your NEXORA server. Check your internet connection and try again.', 0)
    }
    if (!res.ok) throw await readError(res)
    if (endpoint.kind === 'download') return (await res.blob()) as OutputOf<K>
    const json: unknown = await res.json()
    const out = endpoint.output.safeParse(json)
    if (!out.success) {
      console.error(`[api] ${id} returned an unexpected shape`, out.error)
      throw new ApiError('The server sent an unexpected response. Please update NEXORA or try again.', 500)
    }
    return out.data as OutputOf<K>
  }
}
