import { contract, SERVER_ENDPOINTS, type EndpointId } from '@nexora/shared'
import { z } from 'zod'
import { VERSION } from '../version'

/** Reachable without a session — keep in step with @Public() in auth.controller.ts (tested). */
export const PUBLIC_ENDPOINTS: ReadonlySet<EndpointId> = new Set<EndpointId>(['auth.status', 'auth.setup', 'auth.login', 'auth.logout', 'auth.forgotPassword', 'auth.resetPassword'])

type Json = Record<string, unknown>

const toJson = (schema: z.ZodType, io: 'input' | 'output'): Json => {
  const { $schema: _s, ...rest } = z.toJSONSchema(schema, { io, unrepresentable: 'any', target: 'openapi-3.0' }) as Json
  return rest
}

const ErrorBody: Json = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message', 'fieldErrors', 'requestId'],
      properties: {
        code: { type: 'string', enum: ['validation_failed', 'unauthenticated', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'not_available', 'payload_too_large', 'internal'] },
        message: { type: 'string', description: 'Plain-language message, safe to show.' },
        fieldErrors: { type: 'object', additionalProperties: { type: 'string' } },
        requestId: { type: 'string', description: 'Quote this when reporting a problem; it is in the server logs.' }
      }
    }
  }
}

/**
 * OpenAPI 3.0 document generated from the shared contract — the same definitions the server and
 * the web client use, so the documentation can't drift. Endpoints the server doesn't answer yet
 * are listed with `x-available: false` and a 501 response.
 */
export function buildOpenApi(): Json {
  const paths: Record<string, Record<string, Json>> = {}
  for (const id of Object.keys(contract) as EndpointId[]) {
    const e = contract[id]
    const pathParams = [...e.path.matchAll(/:([a-zA-Z]+)/g)].map((m) => m[1]!)
    const path = `/api/v1${e.path.replace(/:([a-zA-Z]+)/g, '{$1}')}`
    const input = toJson(e.input, 'input')
    const props = ((input.properties ?? {}) as Record<string, Json>)
    const required = new Set((input.required ?? []) as string[])
    const available = SERVER_ENDPOINTS.has(id)
    const op: Json = {
      operationId: id,
      tags: [id.split('.')[0]],
      summary: id,
      'x-available': available,
      security: PUBLIC_ENDPOINTS.has(id) ? [] : [{ session: [] }],
      parameters: pathParams.map((name) => ({ name, in: 'path', required: true, schema: props[name] ?? { type: 'string' } })),
      responses: {
        200:
          e.kind === 'download'
            ? { description: 'File', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }
            : { description: 'Success', content: { 'application/json': { schema: toJson(e.output, 'output') } } },
        ...(available ? {} : { 501: { description: 'Not available yet (arrives in a later phase)', content: { 'application/json': { schema: ErrorBody } } } }),
        default: { description: 'Error', content: { 'application/json': { schema: ErrorBody } } }
      }
    }
    const bodyProps = Object.fromEntries(Object.entries(props).filter(([k]) => !pathParams.includes(k)))
    if (e.method === 'GET' || e.method === 'DELETE') {
      for (const [name, schema] of Object.entries(bodyProps)) {
        const isObject = schema.type === 'object' || schema.type === 'array'
        ;(op.parameters as Json[]).push(
          isObject
            ? { name, in: 'query', required: required.has(name), description: 'JSON-encoded', content: { 'application/json': { schema } } }
            : { name, in: 'query', required: required.has(name), schema }
        )
      }
    } else if (Object.keys(bodyProps).length) {
      const body: Json = { type: 'object', properties: bodyProps, required: [...required].filter((k) => !pathParams.includes(k)) }
      op.requestBody = { required: true, content: { [e.kind === 'upload' ? 'multipart/form-data' : 'application/json']: { schema: body } } }
    }
    ;(paths[path] ??= {})[e.method.toLowerCase()] = op
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'NEXORA API',
      version: VERSION,
      description:
        'Generated from packages/shared/src/api/contract.ts. Authentication: the session cookie set by auth.setup / auth.login / auth.resetPassword. Writes must come from an allowed origin with a JSON body. Errors always use the `error` envelope.'
    },
    servers: [{ url: '/' }],
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: '__Host-nexora_session' } } },
    paths
  }
}
