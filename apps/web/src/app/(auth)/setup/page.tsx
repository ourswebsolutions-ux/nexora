'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { SetupInput } from '@nexora/shared'
import { Button, Field, Input, Panel, Select, Skeleton } from '@nexora/ui'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { COUNTRIES, CURRENCIES, guessTimezone, timezones } from '@/lib/locale-data'

export default function SetupPage() {
  const router = useRouter()
  const status = useApi('auth.status', {})
  const needed = status.data?.setupRequired === true

  // Setup runs once. Afterwards this page only redirects.
  useEffect(() => {
    if (status.data && !status.data.setupRequired) router.replace(status.data.authenticated ? '/' : '/login/')
  }, [status.data, router])

  if (!needed) return <Skeleton className="h-96 rounded-xl" />
  return <SetupForm />
}

/** Mounted only in the browser (after the status check), so the time zone can be read directly. */
function SetupForm() {
  const router = useRouter()
  const qc = useQueryClient()
  const [step, setStep] = useState<1 | 2>(1)
  const [zones] = useState(timezones)
  const form = useForm(SetupInput, { businessName: '', ownerName: '', email: '', password: '', currency: 'USD', timezone: guessTimezone(), country: 'US' })
  const { values, set, errors } = form

  const setup = useApiMutation('auth.setup', {
    onSuccess: (out) => {
      qc.setQueryData(['auth.status', {}], out)
      router.replace('/')
    }
  })

  const next = () => {
    const parsed = SetupInput.pick({ businessName: true, currency: true, country: true, timezone: true }).safeParse(values)
    if (!parsed.success) {
      form.validate()
      return
    }
    form.setErrors({})
    setStep(2)
  }

  return (
    <div>
      <h1 className="text-center text-xl font-semibold tracking-[-0.01em]">Set up NEXORA</h1>
      <p className="mt-1.5 text-center text-[13px] text-fg-muted">
        {step === 1 ? 'Tell us about your business. You can change this later.' : 'Create the owner account. Only you can sign in.'}
      </p>
      <Panel className="mt-6 p-5">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (step === 1) return next()
            const data = form.validate()
            if (data) setup.mutate(data, { onError: form.applyServerError })
          }}
          noValidate
        >
          {step === 1 ? (
            <>
              <Field label="Business name" htmlFor="businessName" error={errors.businessName}>
                <Input id="businessName" autoFocus value={values.businessName} onChange={(e) => set('businessName', e.target.value)} aria-invalid={!!errors.businessName} autoComplete="organization" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Currency" htmlFor="currency" hint="Used for every amount.">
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
              </div>
              <Field label="Time zone" htmlFor="timezone" hint="Reports and schedules follow this time zone.">
                <Select id="timezone" value={values.timezone} onChange={(e) => set('timezone', e.target.value)}>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replace(/_/g, ' ')}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button type="submit" variant="primary" className="mt-1 w-full">
                Continue
              </Button>
            </>
          ) : (
            <>
              <Field label="Your name" htmlFor="ownerName" error={errors.ownerName}>
                <Input id="ownerName" autoFocus value={values.ownerName} onChange={(e) => set('ownerName', e.target.value)} aria-invalid={!!errors.ownerName} autoComplete="name" />
              </Field>
              <Field label="Email" htmlFor="email" error={errors.email}>
                <Input id="email" type="email" value={values.email} onChange={(e) => set('email', e.target.value)} aria-invalid={!!errors.email} autoComplete="email" />
              </Field>
              <Field label="Password" htmlFor="password" error={errors.password} hint="At least 10 characters.">
                <Input id="password" type="password" value={values.password} onChange={(e) => set('password', e.target.value)} aria-invalid={!!errors.password} autoComplete="new-password" />
              </Field>
              <div className="mt-1 flex gap-2">
                <Button onClick={() => setStep(1)} disabled={setup.isPending}>
                  Back
                </Button>
                <Button type="submit" variant="primary" className="flex-1" loading={setup.isPending}>
                  Create account
                </Button>
              </div>
            </>
          )}
        </form>
      </Panel>
      <p className="mt-4 text-center text-xs text-fg-subtle">Step {step} of 2</p>
    </div>
  )
}
