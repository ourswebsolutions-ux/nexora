'use client'

import { useState } from 'react'
import { Business } from '@nexora/shared'
import { Field, Input, Select, Skeleton } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { SaveBar, SettingsSection } from '@/components/SettingsSection'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { COUNTRIES, CURRENCIES, timezones } from '@/lib/locale-data'

function BusinessForm({ initial }: { initial: Business }) {
  const form = useForm(Business, initial)
  const { values, set, errors } = form
  // Rendered only after the business loads in the browser, so the list can be read directly.
  const [zones] = useState(() => {
    const all = timezones()
    return all.includes(initial.timezone) ? all : [initial.timezone, ...all]
  })
  const save = useApiMutation('business.update', { invalidates: ['business.get'], success: 'Business details saved' })
  const dirty = JSON.stringify(values) !== JSON.stringify(initial)

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const d = form.validate()
        if (d) save.mutate(d, { onError: form.applyServerError })
      }}
      noValidate
    >
      <SettingsSection title="Business" description="Shown to customers in messages and used on reports.">
        <div className="grid max-w-xl gap-4 sm:grid-cols-2">
          <Field label="Business name" htmlFor="name" error={errors.name} className="sm:col-span-2">
            <Input id="name" value={values.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} />
          </Field>
          <Field label="Support email" htmlFor="supportEmail" error={errors.supportEmail} optional>
            <Input id="supportEmail" type="email" value={values.supportEmail} onChange={(e) => set('supportEmail', e.target.value)} aria-invalid={!!errors.supportEmail} />
          </Field>
          <Field label="Support phone" htmlFor="supportPhone" optional>
            <Input id="supportPhone" type="tel" value={values.supportPhone} onChange={(e) => set('supportPhone', e.target.value)} />
          </Field>
          <Field label="Website" htmlFor="website" optional className="sm:col-span-2">
            <Input id="website" value={values.website} onChange={(e) => set('website', e.target.value)} placeholder="yourstore.com" />
          </Field>
        </div>
      </SettingsSection>
      <SettingsSection title="Region" description="Currency for every amount, and the time zone used for reports and schedules.">
        <div className="grid max-w-xl gap-4 sm:grid-cols-2">
          <Field label="Currency" htmlFor="currency" hint="Should match your Shopify store currency.">
            <Select id="currency" value={values.currency} onChange={(e) => set('currency', e.target.value)}>
              {CURRENCIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {code} · {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Country" htmlFor="country">
            <Select id="country" value={values.country} onChange={(e) => set('country', e.target.value)}>
              {COUNTRIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Time zone" htmlFor="timezone" className="sm:col-span-2">
            <Select id="timezone" value={values.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </SettingsSection>
      <SaveBar dirty={dirty} saving={save.isPending} onDiscard={() => form.setValues(initial)} onSave={() => { const d = form.validate(); if (d) save.mutate(d, { onError: form.applyServerError }) }} />
    </form>
  )
}

export default function GeneralSettingsPage() {
  const q = useApi('business.get', {})
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <Skeleton className="h-80 rounded-xl" />
  return <BusinessForm key={JSON.stringify(q.data)} initial={q.data} />
}
