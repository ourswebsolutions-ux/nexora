'use client'

import { useState } from 'react'
import Link from 'next/link'
import { SupportSettings, integrationDef, type MessagingKind } from '@nexora/shared'
import { Field, Input, Panel, PanelHeader, Segmented, Select, Skeleton, Switch, Textarea, cn } from '@nexora/ui'
import { ErrorState, useConnected } from '@/components/common'
import { SaveBar } from '@/components/SettingsSection'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { LANGUAGES } from '@/lib/locale-data'

const CHANNELS: MessagingKind[] = ['wa_baileys', 'wa_cloud', 'messenger', 'instagram']

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span>
        <span className="block text-[13px] font-medium">{label}</span>
        {hint ? <span className="block text-xs text-fg-muted">{hint}</span> : null}
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} label={label} />
    </label>
  )
}

function Group({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Panel>
      <PanelHeader title={title} description={description} />
      <div className="flex flex-col gap-5 border-t border-line p-4">{children}</div>
    </Panel>
  )
}

export function Behaviour() {
  const q = useApi('ai.settings', {})
  if (q.isError) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />
  return <BehaviourForm initial={q.data} />
}

const words = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)

function BehaviourForm({ initial }: { initial: SupportSettings }) {
  const connected = useConnected()
  const form = useForm(SupportSettings, initial)
  const { values, setValues, errors } = form
  const [keywords, setKeywords] = useState(initial.escalation.keywords.join(', '))
  const save = useApiMutation('ai.updateSettings', { invalidates: ['ai.settings', 'inbox.list'], success: 'AI settings saved' })
  const patch = (p: Partial<SupportSettings>) => setValues((v) => ({ ...v, ...p }))
  const next: SupportSettings = { ...values, escalation: { ...values.escalation, keywords: words(keywords) } }
  const dirty = JSON.stringify(next) !== JSON.stringify(initial)
  const off = !values.enabled
  const setChannel = (k: MessagingKind, p: Partial<SupportSettings['channels'][MessagingKind]>) => patch({ channels: { ...values.channels, [k]: { ...values.channels[k], ...p } } })

  return (
    <div className="space-y-4">
      <Panel className={cn('p-4', off && 'border-warning/40')}>
        <Toggle label={off ? 'AI support is off' : 'AI support is on'} hint={off ? 'AI neither answers nor prepares replies, on any channel.' : 'Switch off to make AI silent on every channel at once.'} checked={values.enabled} onChange={(enabled) => patch({ enabled })} />
      </Panel>

      <fieldset disabled={off} className={cn('space-y-4 transition-opacity', off && 'opacity-60')}>
        <Group title="Who answers" description="You can change this for a single customer in the inbox at any time.">
          <Field label="New messages" hint={values.defaultMode === 'auto' ? 'AI answers by itself, and passes the conversation to you when your rules below say so.' : values.defaultMode === 'suggest' ? 'AI prepares a reply. Nothing is sent until you approve it in the inbox.' : 'AI stays silent. You can still ask it for a suggestion in the inbox.'}>
            <Segmented
              label="New messages"
              value={values.defaultMode}
              onChange={(defaultMode) => patch({ defaultMode })}
              options={[
                { value: 'auto', label: 'AI answers' },
                { value: 'suggest', label: 'AI drafts, I approve' },
                { value: 'human', label: 'I answer' }
              ]}
            />
          </Field>
          {values.defaultMode === 'auto' || CHANNELS.some((k) => values.channels[k].mode === 'auto') ? (
            <Field label="When AI may answer by itself" htmlFor="hours" hint="At other times it prepares a draft for you instead. You set your opening hours in Automations.">
              <Select id="hours" value={values.hours} onChange={(e) => patch({ hours: e.target.value as SupportSettings['hours'] })}>
                <option value="always">Day and night</option>
                <option value="business_hours">Only during opening hours</option>
                <option value="outside_business_hours">Only outside opening hours</option>
              </Select>
            </Field>
          ) : null}
          <div>
            <p className="text-[13px] font-medium">Per channel</p>
            <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
              {CHANNELS.map((k) => {
                const c = values.channels[k]
                return (
                  <li key={k} className="px-3.5 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                      <span className="text-[13px]">
                        {integrationDef(k).name}
                        {!connected.loading && !connected.has(k) ? <span className="ml-2 text-xs text-fg-subtle">not connected</span> : null}
                      </span>
                      <Select value={c.mode} onChange={(e) => setChannel(k, { mode: e.target.value as typeof c.mode })} aria-label={`Who answers on ${integrationDef(k).name}`} className="w-48">
                        <option value="default">Same as above</option>
                        <option value="auto">AI answers</option>
                        <option value="suggest">AI drafts, I approve</option>
                        <option value="off">AI off</option>
                      </Select>
                    </div>
                    {c.mode !== 'off' && (connected.has(k) || c.instructions) ? (
                      <Input className="mt-2" value={c.instructions} maxLength={1000} onChange={(e) => setChannel(k, { instructions: e.target.value })} placeholder="Extra instructions for this channel (optional)" aria-label={`Instructions for ${integrationDef(k).name}`} />
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </div>
        </Group>

        <Group title="How AI writes">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Tone">
              <Segmented label="Tone" value={values.tone} onChange={(tone) => patch({ tone })} options={[{ value: 'friendly', label: 'Friendly' }, { value: 'professional', label: 'Formal' }, { value: 'concise', label: 'Direct' }]} />
            </Field>
            <Field label="Length">
              <Segmented label="Length" value={values.replyLength} onChange={(replyLength) => patch({ replyLength })} options={[{ value: 'short', label: 'Short' }, { value: 'medium', label: 'Medium' }, { value: 'long', label: 'Long' }]} />
            </Field>
            <Field label="Wording" className="sm:col-span-2" hint="How freely sentences are phrased. Facts always come from your data.">
              <Segmented label="Wording" value={values.creativity} onChange={(creativity) => patch({ creativity })} options={[{ value: 'precise', label: 'Plain' }, { value: 'balanced', label: 'Natural' }, { value: 'creative', label: 'Lively' }]} />
            </Field>
          </div>
          <Field label="Languages" error={errors.languages} hint="The first one is used when the customer’s language isn’t clear.">
            <div className="flex flex-wrap gap-1.5">
              {LANGUAGES.map(([code, label]) => {
                const on = values.languages.includes(code)
                return (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={on}
                    onClick={() => patch({ languages: on ? values.languages.filter((l) => l !== code) : [...values.languages, code] })}
                    className={cn('h-7 rounded-full border px-2.5 text-xs transition-colors', on ? 'border-accent bg-accent-soft font-medium text-fg' : 'border-line text-fg-muted hover:border-line-strong')}
                  >
                    {label}
                    {values.languages[0] === code ? <span className="ml-1 text-fg-subtle">first</span> : null}
                  </button>
                )
              })}
            </div>
          </Field>
          <Toggle label="Answer in the customer’s language" hint="When it’s one of the languages above." checked={values.matchCustomerLanguage} onChange={(matchCustomerLanguage) => patch({ matchCustomerLanguage })} />
          <Toggle label="Say that it is an automated assistant" hint="In its first reply to a customer. Meta asks for this, and some countries require it." checked={values.introduce} onChange={(introduce) => patch({ introduce })} />
          <Field label="Your instructions" htmlFor="instructions" optional hint="For example how to sign off, or topics to avoid.">
            <Textarea id="instructions" rows={3} maxLength={4000} value={values.instructions} onChange={(e) => patch({ instructions: e.target.value })} />
          </Field>
        </Group>

        <Group title="Pass the conversation to me when" description="AI then stays silent in that conversation until you answer or hand it back.">
          <Toggle label="The customer complains or is upset" checked={values.escalation.onComplaint} onChange={(v) => patch({ escalation: { ...values.escalation, onComplaint: v } })} />
          <Toggle label="The customer asks for a refund" checked={values.escalation.onRefundRequest} onChange={(v) => patch({ escalation: { ...values.escalation, onRefundRequest: v } })} />
          <Toggle label="AI isn’t sure of the answer" hint="When off, AI tells the customer it doesn’t have that information. It is told never to guess." checked={values.escalation.whenUnsure} onChange={(v) => patch({ escalation: { ...values.escalation, whenUnsure: v } })} />
          <Field label="The message contains one of these words" htmlFor="keywords" hint="Separate words with commas.">
            <Input id="keywords" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="lawyer, broken, complaint" />
          </Field>
          <Field label="What the customer is told" htmlFor="handover" hint="Sent only where AI answers by itself; when it only drafts, nothing goes out without you. Leave empty to say nothing." error={errors['escalation.message']}>
            <Textarea id="handover" rows={2} maxLength={500} value={values.escalation.message} onChange={(e) => patch({ escalation: { ...values.escalation, message: e.target.value } })} />
          </Field>
        </Group>

        <Group title="Limits" description="When a limit is reached, conversations come to you.">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="AI replies to one customer in 24 hours" htmlFor="perConversation" error={errors['limits.perConversation']}>
              <Input id="perConversation" type="number" min={1} max={200} value={values.limits.perConversation || ''} onChange={(e) => patch({ limits: { ...values.limits, perConversation: Math.round(Number(e.target.value)) } })} />
            </Field>
            <Field label="AI replies to all customers in 24 hours" htmlFor="perDay" error={errors['limits.perDay']}>
              <Input id="perDay" type="number" min={1} max={20000} value={values.limits.perDay || ''} onChange={(e) => patch({ limits: { ...values.limits, perDay: Math.round(Number(e.target.value)) } })} />
            </Field>
          </div>
          <p className="text-xs text-fg-muted">
            AI provider, models and spending are in{' '}
            <Link href="/settings/ai/" className="text-accent hover:underline">
              AI settings
            </Link>
            .
          </p>
        </Group>
      </fieldset>

      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        onDiscard={() => (setValues(initial), setKeywords(initial.escalation.keywords.join(', ')))}
        onSave={() => {
          const r = SupportSettings.safeParse(next)
          if (!r.success) {
            form.setErrors(Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message])))
            return
          }
          save.mutate(r.data, { onError: (e) => form.applyServerError(e) })
        }}
      />
    </div>
  )
}
