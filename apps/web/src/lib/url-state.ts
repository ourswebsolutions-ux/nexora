'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

/** Read and update query-string state (filters, open item) so views are linkable and survive reloads. */
export function useUrlState() {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const get = useCallback((key: string) => params.get(key), [params])
  const set = useCallback(
    (patch: Record<string, string | null | undefined>) => {
      const next = new URLSearchParams(params.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === '') next.delete(k)
        else next.set(k, v)
      }
      const qs = next.toString()
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    },
    [params, router, pathname]
  )
  return { get, set }
}

/**
 * A text input bound to a query parameter with debounce. Changes made elsewhere (e.g. the command
 * palette opening /orders/?search=#1042) flow back into the input instead of being overwritten.
 */
export function useDebouncedParam(key: string, delay = 300): [string, (v: string) => void] {
  const url = useUrlState()
  const fromUrl = url.get(key) ?? ''
  const [value, setValue] = useState(fromUrl)
  const last = useRef(fromUrl)

  useEffect(() => {
    if (fromUrl !== last.current) {
      last.current = fromUrl
      setValue(fromUrl)
    }
  }, [fromUrl])

  useEffect(() => {
    const t = setTimeout(() => {
      if (value !== last.current) {
        last.current = value
        url.set({ [key]: value, page: null })
      }
    }, delay)
    return () => clearTimeout(t)
  }, [value, url, key, delay])

  return [value, setValue]
}
