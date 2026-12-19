import { applyDecorators, createParamDecorator, HttpCode, RequestMapping, RequestMethod, SetMetadata, type ExecutionContext } from '@nestjs/common'
import { contract, type Contract, type EndpointId } from '@nexora/shared'
import type { Request } from 'express'
import { z } from 'zod'
import { invalid } from './errors'

/**
 * Binds a controller method to one contract endpoint: the HTTP method and path come from
 * @nexora/shared, so the server can't drift from the web client. The input is decoded and validated
 * with the endpoint's Zod schema (@Input), and the output is parsed with its output schema by
 * ContractInterceptor — unknown fields are stripped, a last line of defence against leaking data.
 */
export const ENDPOINT_META = 'nexora:endpoint'

export type In<K extends EndpointId> = z.output<Contract[K]['input']>
export type Out<K extends EndpointId> = z.input<Contract[K]['output']>

export function Endpoint(id: EndpointId) {
  const e = contract[id]
  return applyDecorators(
    RequestMapping({ path: e.path.replace(/^\//, ''), method: RequestMethod[e.method] }),
    // Every contract endpoint answers 200 with its body (Nest would default POST to 201).
    HttpCode(200),
    SetMetadata(ENDPOINT_META, id)
  )
}

export function endpointOf(ctx: ExecutionContext): EndpointId | undefined {
  return Reflect.getMetadata(ENDPOINT_META, ctx.getHandler()) as EndpointId | undefined
}

function shapeOf(schema: z.ZodType): Record<string, z.ZodType> {
  const s = schema as unknown as { shape?: Record<string, z.ZodType> }
  return s.shape ?? {}
}

/**
 * GET/DELETE inputs arrive as a query string written by the web client: objects as JSON, other
 * values as text. Each value is kept as text when the field accepts text, otherwise read as JSON
 * (numbers, booleans, objects such as a date range).
 */
export function decodeQuery(schema: z.ZodType, query: Record<string, unknown>): Record<string, unknown> {
  const shape = shapeOf(schema)
  const out: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(query)) {
    if (typeof raw !== 'string') continue
    const field = shape[key]
    if (!field || field.safeParse(raw).success) {
      out[key] = raw
      continue
    }
    try {
      out[key] = JSON.parse(raw)
    } catch {
      out[key] = raw
    }
  }
  return out
}

export function fieldErrorsOf(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '')
    if (key && !out[key]) out[key] = issue.message
  }
  return out
}

export function decodeInput(id: EndpointId, req: Pick<Request, 'method' | 'query' | 'body' | 'params'>): unknown {
  const e = contract[id]
  const fromQuery = e.method === 'GET' || e.method === 'DELETE'
  const base = fromQuery ? decodeQuery(e.input, (req.query ?? {}) as Record<string, unknown>) : (req.body ?? {})
  if (typeof base !== 'object' || base === null || Array.isArray(base)) throw invalid('The request was not understood.')
  const merged = { ...(base as Record<string, unknown>), ...(req.params ?? {}) }
  const r = e.input.safeParse(merged)
  if (!r.success) {
    const first = r.error.issues[0]
    throw invalid(first?.message ?? 'Some details look wrong.', fieldErrorsOf(r.error))
  }
  return r.data
}

/** The validated input of the endpoint this handler is bound to. */
export const Input = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const id = endpointOf(ctx)
  if (!id) throw new Error('@Input() used on a handler without @Endpoint()')
  return decodeInput(id, ctx.switchToHttp().getRequest<Request>())
})
