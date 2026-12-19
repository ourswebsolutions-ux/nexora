'use client'

import { useState } from 'react'
import { Laptop, Monitor } from 'lucide-react'
import { ChangePasswordInput } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Field, Input, Skeleton } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { SettingsSection } from '@/components/SettingsSection'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { useFormat } from '@/lib/format'

function PasswordForm() {
  const form = useForm(ChangePasswordInput, { currentPassword: '', newPassword: '' })
  const { values, set, errors } = form
  const change = useApiMutation('auth.changePassword', {
    invalidates: ['auth.sessions'],
    success: 'Password changed. Other devices were signed out.',
    onSuccess: () => form.setValues({ currentPassword: '', newPassword: '' })
  })
  return (
    <form
      className="flex max-w-sm flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const d = form.validate()
        if (d) change.mutate(d, { onError: form.applyServerError })
      }}
    >
      <Field label="Current password" htmlFor="currentPassword" error={errors.currentPassword}>
        <Input id="currentPassword" type="password" autoComplete="current-password" value={values.currentPassword} onChange={(e) => set('currentPassword', e.target.value)} aria-invalid={!!errors.currentPassword} />
      </Field>
      <Field label="New password" htmlFor="newPassword" error={errors.newPassword} hint="At least 10 characters.">
        <Input id="newPassword" type="password" autoComplete="new-password" value={values.newPassword} onChange={(e) => set('newPassword', e.target.value)} aria-invalid={!!errors.newPassword} />
      </Field>
      <Button type="submit" className="self-start" loading={change.isPending}>
        Change password
      </Button>
    </form>
  )
}

function Sessions() {
  const fmt = useFormat()
  const q = useApi('auth.sessions', {})
  const [confirm, setConfirm] = useState(false)
  const revoke = useApiMutation('auth.revokeOtherSessions', { invalidates: ['auth.sessions'], success: 'Signed out of other devices', onSuccess: () => setConfirm(false) })
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-24" />
  const others = q.data.filter((s) => !s.current).length
  return (
    <div className="max-w-xl">
      <ul className="divide-y divide-line rounded-lg border border-line">
        {q.data.map((s) => (
          <li key={s.id} className="flex items-center gap-3 px-3.5 py-3">
            {/desktop/i.test(s.device) ? <Monitor className="size-4 text-fg-subtle" aria-hidden /> : <Laptop className="size-4 text-fg-subtle" aria-hidden />}
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">{s.device}</p>
              <p className="text-xs text-fg-muted">
                {s.location ?? 'Unknown location'} · {s.current ? 'Active now' : `Last active ${fmt.relative(s.lastActiveAt)}`}
              </p>
            </div>
            {s.current ? <Badge tone="success">This device</Badge> : null}
          </li>
        ))}
      </ul>
      <Button className="mt-3" disabled={!others} onClick={() => setConfirm(true)}>
        Sign out of other devices
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Sign out of other devices?"
        description={`${others} other device${others === 1 ? '' : 's'} will need to sign in again. Automations keep running.`}
        confirmLabel="Sign out others"
        loading={revoke.isPending}
        onConfirm={() => revoke.mutate({})}
      />
    </div>
  )
}

export default function SecurityPage() {
  const auth = useApi('auth.status', {})
  return (
    <div>
      <SettingsSection title="Owner account" description="NEXORA has one owner account with full access.">
        <dl className="max-w-sm space-y-2 text-[13px]">
          <div className="flex gap-3">
            <dt className="w-16 text-fg-muted">Name</dt>
            <dd>{auth.data?.owner?.name ?? '—'}</dd>
          </div>
          <div className="flex gap-3">
            <dt className="w-16 text-fg-muted">Email</dt>
            <dd>{auth.data?.owner?.email ?? '—'}</dd>
          </div>
        </dl>
      </SettingsSection>
      <SettingsSection title="Password" description="Changing it signs you out everywhere else.">
        <PasswordForm />
      </SettingsSection>
      <SettingsSection title="Signed-in devices" description="Browsers and desktop apps signed in to your account.">
        <Sessions />
      </SettingsSection>
    </div>
  )
}
