'use client'

import { useState } from 'react'
import Link from 'next/link'
import { MailCheck, TerminalSquare } from 'lucide-react'
import { ForgotPasswordInput } from '@nexora/shared'
import { Button, Field, Input, Panel } from '@nexora/ui'
import { useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'

export default function ForgotPasswordPage() {
  const form = useForm(ForgotPasswordInput, { email: '' })
  const { values, set, errors } = form
  const [delivery, setDelivery] = useState<'email' | 'command' | null>(null)
  const request = useApiMutation('auth.forgotPassword', { onSuccess: (out) => setDelivery(out.delivery) })

  return (
    <div>
      <h1 className="text-center text-xl font-semibold tracking-[-0.01em]">Reset your password</h1>
      <p className="mt-1.5 text-center text-[13px] text-fg-muted">We’ll get you a link to choose a new one.</p>
      <Panel className="mt-6 p-5">
        {delivery === 'email' ? (
          <div className="flex flex-col items-center gap-2 text-center" role="status">
            <MailCheck className="size-6 text-success" aria-hidden />
            <p className="text-[13px] font-medium">Check your inbox</p>
            <p className="text-[13px] leading-relaxed text-fg-muted">If {values.email} is the owner’s address, a reset link is on its way. It works once, for 30 minutes.</p>
          </div>
        ) : delivery === 'command' ? (
          <div className="flex flex-col gap-3" role="status">
            <div className="flex items-center gap-2">
              <TerminalSquare className="size-5 text-fg-muted" aria-hidden />
              <p className="text-[13px] font-medium">This server can’t send email yet</p>
            </div>
            <p className="text-[13px] leading-relaxed text-fg-muted">Ask whoever runs your NEXORA server to create a reset link. They run this on the server and send you the link it prints:</p>
            <code className="block rounded-lg bg-muted px-3 py-2 font-mono text-xs">npm run cli -- reset-password</code>
            <p className="text-xs text-fg-subtle">The link works once, for 30 minutes. Setting up email for your server makes this automatic.</p>
          </div>
        ) : (
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              const data = form.validate()
              if (data) request.mutate(data, { onError: form.applyServerError })
            }}
          >
            <Field label="Email" htmlFor="email" error={errors.email}>
              <Input id="email" type="email" autoFocus value={values.email} onChange={(e) => set('email', e.target.value)} aria-invalid={!!errors.email} autoComplete="email" />
            </Field>
            <Button type="submit" variant="primary" className="w-full" loading={request.isPending}>
              Get a reset link
            </Button>
          </form>
        )}
      </Panel>
      <p className="mt-4 text-center text-xs">
        <Link href="/login/" className="text-fg-muted underline-offset-2 hover:text-fg hover:underline">
          Back to sign in
        </Link>
      </p>
    </div>
  )
}
