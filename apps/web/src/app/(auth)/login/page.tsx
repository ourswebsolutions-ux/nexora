'use client'

import { Suspense, useEffect } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { LoginInput } from '@nexora/shared'
import { Button, Field, Input, Panel } from '@nexora/ui'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'

/** Only same-app paths are allowed as a return address. */
function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/'
}

function LoginForm() {
  const router = useRouter()
  const params = useSearchParams()
  const qc = useQueryClient()
  const status = useApi('auth.status', {})
  const form = useForm(LoginInput, { email: '', password: '' })
  const { values, set, errors } = form
  const target = safeNext(params.get('next'))

  useEffect(() => {
    if (!status.data) return
    if (status.data.setupRequired) router.replace('/setup/')
    else if (status.data.authenticated) router.replace(target)
  }, [status.data, router, target])

  const login = useApiMutation('auth.login', {
    onSuccess: (out) => {
      qc.setQueryData(['auth.status', {}], out)
      router.replace(target)
    }
  })

  return (
    <div>
      <h1 className="text-center text-xl font-semibold tracking-[-0.01em]">Sign in</h1>
      <p className="mt-1.5 text-center text-[13px] text-fg-muted">Welcome back.</p>
      <Panel className="mt-6 p-5">
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            const data = form.validate()
            if (data) login.mutate(data, { onError: form.applyServerError })
          }}
        >
          <Field label="Email" htmlFor="email" error={errors.email}>
            <Input id="email" type="email" autoFocus value={values.email} onChange={(e) => set('email', e.target.value)} aria-invalid={!!errors.email} autoComplete="email" />
          </Field>
          <Field label="Password" htmlFor="password" error={errors.password}>
            <Input id="password" type="password" value={values.password} onChange={(e) => set('password', e.target.value)} aria-invalid={!!errors.password} autoComplete="current-password" />
          </Field>
          <Button type="submit" variant="primary" className="mt-1 w-full" loading={login.isPending}>
            Sign in
          </Button>
        </form>
      </Panel>
      <p className="mt-4 text-center text-xs">
        <Link href="/forgot-password/" className="text-fg-muted underline-offset-2 hover:text-fg hover:underline">
          Forgot your password?
        </Link>
      </p>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  )
}
