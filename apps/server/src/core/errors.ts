/**
 * Errors the owner may see. Every message is plain language; technical detail goes to the logs.
 * The HTTP body is always: { error: { code, message, fieldErrors, requestId } }.
 */
export type ErrorCode =
  | 'validation_failed'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'not_available'
  | 'payload_too_large'
  | 'unavailable'
  | 'provider_error'
  | 'internal'

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly fieldErrors: Record<string, string> = {},
    readonly retryAfterSeconds?: number
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export const invalid = (message: string, fieldErrors: Record<string, string> = {}) => new AppError(400, 'validation_failed', message, fieldErrors)
export const unauthenticated = (message = 'Please sign in to continue.') => new AppError(401, 'unauthenticated', message)
export const forbidden = (message = 'Your account can’t do this.') => new AppError(403, 'forbidden', message)
export const notFound = (what: string) => new AppError(404, 'not_found', `This ${what} no longer exists.`)
export const conflict = (message: string) => new AppError(409, 'conflict', message)
export const tooMany = (message: string, retryAfterSeconds: number) => new AppError(429, 'rate_limited', message, {}, retryAfterSeconds)
export const notAvailable = (message = 'This part of NEXORA isn’t available yet. It arrives in a later update.') => new AppError(501, 'not_available', message)
export const unavailable = () => new AppError(503, 'unavailable', 'NEXORA can’t reach its database right now. Please try again in a minute.', {}, 30)
/** An outside service (Shopify, Meta, …) refused or failed; the message says what to do. */
export const providerFailure = (message: string, retryAfterSeconds?: number) => new AppError(502, 'provider_error', message, {}, retryAfterSeconds)
