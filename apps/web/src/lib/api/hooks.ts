'use client'

import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query'
import type { EndpointId, InputOf, OutputOf } from '@nexora/shared'
import { toast } from 'sonner'
import { call } from './client'
import { errorMessage } from './types'

export const queryKey = <K extends EndpointId>(id: K, input?: InputOf<K>) => (input === undefined ? [id] : [id, input])

/** Read an endpoint. While refetching with new input, the previous data stays on screen. */
export function useApi<K extends EndpointId>(
  id: K,
  input: InputOf<K>,
  options: Omit<UseQueryOptions<OutputOf<K>, Error>, 'queryKey' | 'queryFn'> = {}
) {
  return useQuery<OutputOf<K>, Error>({
    queryKey: queryKey(id, input),
    queryFn: () => call(id, input),
    placeholderData: keepPreviousData,
    ...options
  })
}

/**
 * Call a mutating endpoint. `invalidates` lists the endpoints whose cached data the change affects;
 * they are refetched on success. Errors show a plain-language toast unless `silent`.
 */
export function useApiMutation<K extends EndpointId>(
  id: K,
  opts: {
    invalidates?: EndpointId[]
    success?: string | ((out: OutputOf<K>) => string | null)
    silent?: boolean
    onSuccess?: (out: OutputOf<K>, input: InputOf<K>) => void
  } = {}
) {
  const qc = useQueryClient()
  return useMutation<OutputOf<K>, Error, InputOf<K>>({
    mutationFn: (input) => call(id, input),
    onSuccess: async (out, input) => {
      await Promise.all((opts.invalidates ?? []).map((e) => qc.invalidateQueries({ queryKey: [e] })))
      const msg = typeof opts.success === 'function' ? opts.success(out) : opts.success
      if (msg) toast.success(msg)
      opts.onSuccess?.(out, input)
    },
    onError: (err) => {
      if (!opts.silent) toast.error(errorMessage(err))
    }
  })
}
