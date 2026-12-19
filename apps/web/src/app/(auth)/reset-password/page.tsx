'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { Password } from '@nexora/shared'
import { Button, Field, Input, Panel } from '@nexora/ui'
import { useApiMutation } from '@/lib/api/hooks'
import { ApiError, errorMessage } from '@/lib/api/types'
import { useForm } from '@/lib/form'

const NewPassword = z
  .object({ newPassword: Password, confirm: z.string() })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'The two passwords don’t match' })

/**
 * The link's token sits after "#" so it never reaches a server log. It is read once, then removed
 * from the address bar so it doesn't linger in history.
 */
let token: string | null = null
function readToken(): string {
  if (token === null) {
    const m = /(?:^|[#&])token=([A-Za-z0-9_-]+)/.exec(window.location.hash)
    token = m?.[1] ?? ''
    if (token) window.history.replaceState(null, '', window.location.pathname)
  }
  return token
}

export default function ResetPasswordPage() {
  const router = useRouter()
  const qc = useQueryClient()
  const linkToken = useSyncExternalStore(
    () => () => undefined,
    readToken,
    () => null
  )
  const form = useForm(NewPassword, { newPassword: '', confirm: '' })
  const { values, set, errors } = form
  const [failed, setFailed] = useState<string | null>(null)
  const reset = useApiMutation('auth.resetPassword', {
    silent: true,
    onSuccess: (out) => {
      qc.setQueryData(['auth.status', {}], out)
      router.replace('/')
    }
  })

  if (linkToken === null) return null

  return (
    <div>
      <h1 className="text-center text-xl font-semibold tracking-[-0.01em]">Choose a new password</h1>
      <p className="mt-1.5 text-center text-[13px] text-fg-muted">You’ll be signed out everywhere else.</p>
      <Panel className="mt-6 p-5">
        {!linkToken || failed ? (
          <div className="flex flex-col gap-3 text-center" role="alert">
            <p className="text-[13px] font-medium">{failed ? 'This link didn’t work' : 'This link is incomplete'}</p>
            <p className="text-[13px] leading-relaxed text-fg-muted">{failed ?? 'Open the whole link from your email or from whoever created it, or ask for a new one.'}</p>
            <Link href="/forgot-password/" className="text-[13px] font-medium text-accent hover:underline">
              Get a new link
            </Link>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const data = form.validate()
              if (!data) return
              reset.mutate(
                { token: linkToken, newPassword: data.newPassword },
                {
                  // Field problems show on the field; an expired or used link replaces the form.
                  onError: (err) => (err instanceof ApiError && Object.keys(err.fieldErrors).length ? form.applyServerError(err) : setFailed(errorMessage(err)))
                }
              )
            }}
          >
            <Field label="New password" htmlFor="newPassword" error={errors.newPassword} hint="At least 10 characters.">
              <Input id="newPassword" type="password" autoFocus autoComplete="new-password" value={values.newPassword} onChange={(e) => set('newPassword', e.target.value)} aria-invalid={!!errors.newPassword} />
            </Field>
            <Field label="Type it again" htmlFor="confirm" error={errors.confirm}>
              <Input id="confirm" type="password" autoComplete="new-password" value={values.confirm} onChange={(e) => set('confirm', e.target.value)} aria-invalid={!!errors.confirm} />
            </Field>
            <Button type="submit" variant="primary" className="w-full" loading={reset.isPending}>
              Save and sign in
            </Button>
          </form>
        )}
      </Panel>
    </div>
  )
}
