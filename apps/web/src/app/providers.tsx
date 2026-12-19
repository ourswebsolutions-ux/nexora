'use client'

import * as React from 'react'
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from 'sonner'
import { TooltipProvider } from '@nexora/ui'
import type { Preferences } from '@nexora/shared'
import { AppearanceProvider, useAppearance } from '@/lib/appearance'
import { call } from '@/lib/api/client'
import { ApiError } from '@/lib/api/types'

function makeClient(): QueryClient {
  let client: QueryClient
  // A 401 anywhere means the session ended: refresh auth status so the guard sends the owner to sign-in.
  const onError = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) void client.invalidateQueries({ queryKey: ['auth.status'] })
  }
  client = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        // Client errors and features not built yet (501) never succeed on retry.
        retry: (count, error) => !(error instanceof ApiError && ((error.status > 0 && error.status < 500) || error.status === 501)) && count < 2
      }
    }
  })
  return client
}

function ThemedToaster() {
  const { prefs } = useAppearance()
  const [dark, setDark] = React.useState(false)
  React.useEffect(() => {
    const html = document.documentElement
    const update = () => setDark(html.classList.contains('dark'))
    update()
    const obs = new MutationObserver(update)
    obs.observe(html, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [prefs.theme])
  return (
    <Toaster
      theme={dark ? 'dark' : 'light'}
      position="top-center"
      closeButton
      toastOptions={{
        classNames: {
          toast: '!bg-surface !text-fg !border-line !shadow-lg !rounded-xl !text-[13px] !font-sans',
          description: '!text-fg-muted',
          closeButton: '!bg-surface !border-line !text-fg-muted'
        }
      }}
    />
  )
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(makeClient)

  // Appearance follows the owner across devices; a failed save (e.g. signed out) is harmless.
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const persist = React.useCallback((p: Preferences) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      call('preferences.update', p)
        .then((saved) => client.setQueryData(['preferences.get', {}], saved))
        .catch(() => undefined)
    }, 600)
  }, [client])

  return (
    <QueryClientProvider client={client}>
      <AppearanceProvider onPersist={persist}>
        <TooltipProvider delayDuration={350}>
          {children}
          <ThemedToaster />
        </TooltipProvider>
      </AppearanceProvider>
    </QueryClientProvider>
  )
}
