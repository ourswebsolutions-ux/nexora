'use client'

import { useCallback, useState } from 'react'
import type { z } from 'zod'
import { ApiError } from './api/types'

/**
 * Minimal form state that validates with the same Zod schema the server uses, so a message the
 * browser shows is exactly the rule the server enforces.
 */
export function useForm<S extends z.ZodType<Record<string, unknown>>>(schema: S, initial: z.input<S>) {
  const [values, setValues] = useState<z.input<S>>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})

  const set = useCallback(<K extends keyof z.input<S>>(key: K, value: z.input<S>[K]) => {
    setValues((v) => ({ ...(v as object), [key]: value }) as z.input<S>)
    setErrors((e) => {
      if (!e[key as string]) return e
      const { [key as string]: _, ...rest } = e
      return rest
    })
  }, [])

  /** Returns parsed data, or null after showing field errors. */
  const validate = useCallback((): z.output<S> | null => {
    const r = schema.safeParse(values)
    if (r.success) {
      setErrors({})
      return r.data
    }
    const next: Record<string, string> = {}
    for (const issue of r.error.issues) {
      const key = issue.path.join('.')
      if (!next[key]) next[key] = issue.message
    }
    setErrors(next)
    return null
  }, [schema, values])

  /** Show field errors the server returned (e.g. "Required" on a credential). */
  const applyServerError = useCallback((err: unknown) => {
    if (err instanceof ApiError && Object.keys(err.fieldErrors).length) setErrors(err.fieldErrors)
  }, [])

  return { values, set, setValues, errors, setErrors, validate, applyServerError }
}
