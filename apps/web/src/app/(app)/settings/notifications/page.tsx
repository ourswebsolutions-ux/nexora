'use client'

import Link from 'next/link'
import { Send } from 'lucide-react'
import { OWNER_EVENTS, OwnerNotificationSettings, integrationDef } from '@nexora/shared'
import { Button, Field, Input, Select, Skeleton, Switch, cn } from '@nexora/ui'
import { ErrorState, Notice, useConnected } from '@/components/common'
import { SaveBar, SettingsSection } from '@/components/SettingsSection'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { toast } from 'sonner'

function NotificationsForm({ initial }: { initial: OwnerNotificationSettings }) {
  const connected = useConnected()
  const form = useForm(OwnerNotificationSettings, initial)
  const { values, setValues, errors } = form
  const patch = (p: Partial<OwnerNotificationSettings>) => setValues((v) => ({ ...v, ...p }))
  const save = useApiMutation('notifications.updateSettings', { invalidates: ['notifications.settings'], success: 'Notification settings saved' })
  const test = useApiMutation('notifications.sendTest', { onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)) })
  const dirty = JSON.stringify(values) !== JSON.stringify(initial)
  const wa = connected.any('wa_baileys', 'wa_cloud')
  const submit = () => {
    const d = form.validate()
    if (d) save.mutate(d, { onError: form.applyServerError })
  }

  return (
    <div>
      <SettingsSection title="WhatsApp alerts" description="Get important events on your own WhatsApp. Turning this off never affects orders or automations.">
        <div className="flex max-w-xl flex-col gap-4">
          {!connected.loading && !wa ? (
            <Notice
              tone="info"
              action={
                <Link href="/settings/integrations/?connect=wa_baileys" className="text-[13px] font-medium text-accent hover:underline">
                  Connect
                </Link>
              }
            >
              Connect WhatsApp to receive alerts on your phone.
            </Notice>
          ) : null}
          <label className="flex items-center justify-between gap-4 rounded-lg border border-line px-3.5 py-3">
            <span>
              <span className="block text-[13px] font-medium">Send me WhatsApp alerts</span>
              <span className="block text-xs text-fg-muted">You’ll always see them in NEXORA too.</span>
            </span>
            <Switch checked={values.whatsappEnabled} onCheckedChange={(v) => patch({ whatsappEnabled: v })} label="Send me WhatsApp alerts" />
          </label>
          <div className={cn('grid gap-4 sm:grid-cols-2', !values.whatsappEnabled && 'pointer-events-none opacity-50')} aria-disabled={!values.whatsappEnabled}>
            <Field label="Your WhatsApp number" htmlFor="recipientPhone" error={errors.recipientPhone} hint="With country code, e.g. +44 7700 900123">
              <Input id="recipientPhone" type="tel" value={values.recipientPhone} onChange={(e) => patch({ recipientPhone: e.target.value })} aria-invalid={!!errors.recipientPhone} disabled={!values.whatsappEnabled} />
            </Field>
            <Field label="Send with" htmlFor="provider">
              <Select id="provider" value={values.provider} onChange={(e) => patch({ provider: e.target.value as OwnerNotificationSettings['provider'] })} disabled={!values.whatsappEnabled}>
                <option value="default">Default WhatsApp connection</option>
                {connected.has('wa_baileys') ? <option value="wa_baileys">{integrationDef('wa_baileys').name}</option> : null}
                {connected.has('wa_cloud') ? <option value="wa_cloud">{integrationDef('wa_cloud').name}</option> : null}
              </Select>
            </Field>
          </div>
          <Button className="self-start" size="sm" onClick={() => test.mutate({})} loading={test.isPending} disabled={dirty}>
            <Send />
            Send a test alert
          </Button>
          {dirty ? <p className="-mt-2 text-xs text-fg-subtle">Save your changes to send a test.</p> : null}
        </div>
      </SettingsSection>

      <SettingsSection title="What to send" description="Choose the events worth a message. Repeats of the same event are grouped, never sent twice.">
        <ul className="max-w-xl divide-y divide-line rounded-lg border border-line">
          {OWNER_EVENTS.map((e) => (
            <li key={e.key}>
              <label className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                <span>
                  <span className="block text-[13px] font-medium">{e.title}</span>
                  <span className="block text-xs text-fg-muted">{e.description}</span>
                </span>
                <Switch size="sm" checked={values.events[e.key] ?? false} onCheckedChange={(v) => patch({ events: { ...values.events, [e.key]: v } })} label={e.title} />
              </label>
            </li>
          ))}
        </ul>
      </SettingsSection>

      <SettingsSection title="Timing" description="During quiet hours nothing is sent to your WhatsApp. Alerts still appear in NEXORA.">
        <div className="flex max-w-xl flex-col gap-4">
          <label className="flex items-center justify-between gap-4">
            <span className="text-[13px] font-medium">Quiet hours</span>
            <Switch checked={values.quietHours.enabled} onCheckedChange={(v) => patch({ quietHours: { ...values.quietHours, enabled: v } })} label="Quiet hours" />
          </label>
          <div className={cn('grid grid-cols-2 gap-3 sm:w-72', !values.quietHours.enabled && 'opacity-50')}>
            <Field label="From" htmlFor="qfrom" error={errors['quietHours.from']}>
              <Input id="qfrom" type="time" value={values.quietHours.from} disabled={!values.quietHours.enabled} onChange={(e) => patch({ quietHours: { ...values.quietHours, from: e.target.value } })} />
            </Field>
            <Field label="To" htmlFor="qto" error={errors['quietHours.to']}>
              <Input id="qto" type="time" value={values.quietHours.to} disabled={!values.quietHours.enabled} onChange={(e) => patch({ quietHours: { ...values.quietHours, to: e.target.value } })} />
            </Field>
          </div>
          <Field label="Daily summary at" htmlFor="summaryAt" error={errors.dailySummaryAt} className="sm:w-34">
            <Input id="summaryAt" type="time" value={values.dailySummaryAt} onChange={(e) => patch({ dailySummaryAt: e.target.value })} />
          </Field>
        </div>
      </SettingsSection>
      <SaveBar dirty={dirty} saving={save.isPending} onDiscard={() => form.setValues(initial)} onSave={submit} />
    </div>
  )
}

export default function NotificationSettingsPage() {
  const q = useApi('notifications.settings', {})
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />
  return <NotificationsForm key={JSON.stringify(q.data)} initial={q.data} />
}
