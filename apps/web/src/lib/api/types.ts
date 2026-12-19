import type { EndpointId, InputOf, OutputOf } from '@nexora/shared'

/** A transport executes one contract endpoint. The HTTP transport talks to the NEXORA server; the
 *  development mock answers from in-browser sample data. Both implement every endpoint. */
export interface Transport {
  readonly kind: 'http' | 'mock'
  call<K extends EndpointId>(id: K, input: InputOf<K>): Promise<OutputOf<K>>
}

/** Errors shown to the owner carry a plain-language message; `status` lets the app react (e.g. 401). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fieldErrors: Record<string, string> = {},
    /** The server's machine-readable code, e.g. "not_available" (501) or "rate_limited". */
    readonly code = ''
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return 'Something went wrong. Please try again.'
}

/** The feature behind this endpoint isn't built yet (a later phase): the server answered 501. */
export function isNotAvailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 501
}
