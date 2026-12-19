import { z } from 'zod'

const KEEP = new Set(['type', 'properties', 'required', 'items', 'enum', 'description', 'anyOf', 'const'])

/**
 * JSON Schema for a Zod schema, reduced to the subset every provider accepts in strict mode: every
 * property required, no extra properties, no length or range keywords (NEXORA checks those itself
 * when it parses the answer).
 */
export function providerSchema(schema: z.ZodType): Record<string, unknown> {
  return clean(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>)
}

function clean(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(node)) {
    if (!KEEP.has(k)) continue
    if (k === 'properties') out[k] = Object.fromEntries(Object.entries(v as Record<string, Record<string, unknown>>).map(([name, p]) => [name, clean(p)]))
    else if (k === 'items') out[k] = clean(v as Record<string, unknown>)
    else if (k === 'anyOf') out[k] = (v as Record<string, unknown>[]).map(clean)
    else out[k] = v
  }
  if (out.type === 'object') {
    out.required = Object.keys((out.properties as object) ?? {})
    out.additionalProperties = false
  }
  return out
}

/** Reads the model's JSON, tolerating a Markdown code fence around it. */
export function parseAnswer<T>(schema: z.ZodType<T>, text: string): T | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    const r = schema.safeParse(JSON.parse(body))
    return r.success ? r.data : null
  } catch {
    return null
  }
}
