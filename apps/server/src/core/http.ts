import { randomUUID } from 'node:crypto'
import {
  Catch,
  HttpException,
  Inject,
  Injectable,
  StreamableFile,
  type ArgumentsHost,
  type CallHandler,
  type ExceptionFilter,
  type ExecutionContext,
  type NestInterceptor
} from '@nestjs/common'
import { databaseErrorReason, isDatabaseUnavailable } from '@nexora/db'
import { contract, SERVER_ENDPOINTS, type EndpointId } from '@nexora/shared'
import type { NextFunction, Request, Response } from 'express'
import type { Logger } from 'pino'
import { map, type Observable } from 'rxjs'
import type { Config } from '../config/env'
import { endpointOf } from './contract'
import { AppError, forbidden, notAvailable, tooMany, unavailable } from './errors'
import { LOGGER } from './providers'

export const API_PREFIX = 'api/v1'

declare module 'express-serve-static-core' {
  interface Request {
    id: string
  }
}

/* ------------------------------------------------------------ not yet built ---- */

/** Contract endpoints the server does not answer yet, as method + path patterns. */
const PENDING: { method: string; pattern: RegExp }[] = (Object.keys(contract) as EndpointId[])
  .filter((id) => !SERVER_ENDPOINTS.has(id))
  .map((id) => ({
    method: contract[id].method,
    pattern: new RegExp(`^/${API_PREFIX}${contract[id].path.replace(/:[a-zA-Z]+/g, '[^/]+')}/?$`)
  }))

export function isPendingEndpoint(method: string, path: string): boolean {
  return PENDING.some((p) => p.method === method && p.pattern.test(path))
}

/* ------------------------------------------------------------------ errors ---- */

/**
 * Every error leaves in one shape: { error: { code, message, fieldErrors, requestId } }.
 * Unexpected errors are logged with the request id and answered with a generic message — never a
 * stack trace or internal detail.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly log: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp()
    const req = http.getRequest<Request>()
    const res = http.getResponse<Response>()
    let err: AppError
    if (exception instanceof AppError) err = exception
    else if (exception instanceof HttpException) err = fromHttpException(exception, req)
    else if (isDatabaseUnavailable(exception)) {
      this.log.error({ requestId: req.id, path: req.path, reason: databaseErrorReason(exception) }, 'database unavailable')
      err = unavailable()
    } else {
      this.log.error({ err: exception, requestId: req.id, path: req.path }, 'unhandled error')
      err = new AppError(500, 'internal', 'Something went wrong on the server. Please try again.')
    }
    sendError(req, res, err)
  }
}

/** Writes the standard error body. Also used by Express middleware, which runs outside Nest's filters. */
export function sendError(req: Request, res: Response, err: AppError): void {
  if (res.headersSent) return
  if (err.retryAfterSeconds) res.setHeader('Retry-After', String(err.retryAfterSeconds))
  res.status(err.status).json({ error: { code: err.code, message: err.message, fieldErrors: err.fieldErrors, requestId: req.id } })
}

function fromHttpException(e: HttpException, req: Request): AppError {
  const status = e.getStatus()
  if (status === 404) {
    // Nest's not-found handler is mounted under the prefix, where req.path is relative: use the full URL.
    if (isPendingEndpoint(req.method, req.originalUrl.split('?')[0] ?? '')) return notAvailable()
    return new AppError(404, 'not_found', 'This address doesn’t exist on the NEXORA server.')
  }
  if (status === 413) return new AppError(413, 'payload_too_large', 'That is too large to send.')
  if (status === 400) return new AppError(400, 'validation_failed', 'The request was not understood.')
  if (status === 401) return new AppError(401, 'unauthenticated', 'Please sign in to continue.')
  if (status === 403) return forbidden()
  if (status === 429) return tooMany('Too many requests. Please wait a moment.', 60)
  return new AppError(status >= 500 ? 500 : status, status >= 500 ? 'internal' : 'validation_failed', status >= 500 ? 'Something went wrong on the server. Please try again.' : 'The request was not understood.')
}

/* ------------------------------------------------------------------ output ---- */

/**
 * Parses every response with the endpoint's output schema. Zod drops fields the contract doesn't
 * declare, so a database row can never leak extra columns (password hashes, ciphertext).
 */
@Injectable()
export class ContractInterceptor implements NestInterceptor {
  constructor(@Inject(LOGGER) private readonly log: Logger) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const id = endpointOf(ctx)
    if (!id) return next.handle()
    const { output: schema, kind } = contract[id]
    return next.handle().pipe(
      map((out: unknown) => {
        // Files are made by NEXORA itself and have no fields to filter.
        if (kind === 'download' && out instanceof StreamableFile) return out
        const r = schema.safeParse(out)
        if (!r.success) {
          this.log.error({ endpoint: id, issues: r.error.issues.slice(0, 5) }, 'response does not match the contract')
          throw new AppError(500, 'internal', 'Something went wrong on the server. Please try again.')
        }
        // Nest answers null with an empty body, which isn't JSON.
        if (r.data === null) {
          ctx.switchToHttp().getResponse<Response>().type('application/json')
          return 'null'
        }
        return r.data
      })
    )
  }
}

/* -------------------------------------------------------------- middleware ---- */

export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id')
  req.id = incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID()
  res.setHeader('X-Request-Id', req.id)
  next()
}

/**
 * CSRF protection for cookie sessions: a browser always sends Origin on cross-site writes, so a
 * write from any origin other than NEXORA's own (or an allowed app origin) is refused. JSON bodies
 * add a second layer: other sites can't send `application/json` without a CORS preflight, which
 * the CORS allowlist rejects.
 */
export function originCheck(config: Config) {
  const allowed = new Set(config.allowedOrigins)
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
    const origin = req.header('origin')
    if (origin && !allowed.has(origin)) return sendError(req, res, forbidden('This request came from a site NEXORA doesn’t trust.'))
    const type = req.header('content-type') ?? ''
    const hasBody = (req.headers['content-length'] && req.headers['content-length'] !== '0') || req.headers['transfer-encoding']
    if (hasBody && !type.startsWith('application/json') && !type.startsWith('multipart/form-data')) {
      return sendError(req, res, new AppError(415, 'validation_failed', 'The request was not understood.'))
    }
    next()
  }
}

/** Coarse per-IP limit for the whole API (single api instance in v1, so memory is enough). */
export function ipRateLimit(limit = 600, windowMs = 60_000) {
  const hits = new Map<string, { n: number; reset: number }>()
  setInterval(() => {
    const now = Date.now()
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k)
  }, windowMs).unref()
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now()
    const key = req.ip ?? 'unknown'
    const h = hits.get(key)
    if (!h || h.reset <= now) hits.set(key, { n: 1, reset: now + windowMs })
    else if (++h.n > limit) return sendError(req, res, tooMany('Too many requests. Please wait a moment.', Math.ceil((h.reset - now) / 1000)))
    next()
  }
}

export function accessLog(log: Logger) {
  return (req: Request, res: Response, next: NextFunction) => {
    const started = process.hrtime.bigint()
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6
      // Path only: query strings are not logged.
      log.info({ requestId: req.id, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Math.round(ms) }, 'request')
    })
    next()
  }
}

/** JSON bodies up to 100 kB; a malformed body gets the standard error instead of a stack trace. */
export function jsonBody(parse: (req: Request, res: Response, next: (err?: unknown) => void) => void) {
  return (req: Request, res: Response, next: NextFunction) =>
    parse(req, res, (err?: unknown) => {
      if (!err) return next()
      const status = (err as { status?: number }).status
      sendError(req, res, status === 413 ? new AppError(413, 'payload_too_large', 'That is too large to send.') : new AppError(400, 'validation_failed', 'The request was not understood.'))
    })
}
