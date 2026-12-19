'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Check, CheckCircle2, ChevronDown, Copy, KeyRound, Loader2, Minus, X, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { integrationDef, type Integration, type TestResult } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Field, Input, Select, Sheet, Switch, buttonClass, cn } from '@nexora/ui'
import { Notice } from '@/components/common'
import { isAvailable, isLiveIntegration } from '@/lib/api/client'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'

const INV = ['integrations.list', 'automations.list', 'whatsapp.routing', 'ai.settings', 'dashboard.summary'] as const

export function statusBadge(i: Integration) {
  if (i.status === 'error') return <Badge tone="danger" dot>Problem</Badge>
  if (i.status === 'connecting') return <Badge tone="info" dot>Connecting</Badge>
  if ((i.status === 'connected' || i.status === 'unverified') && !i.enabled) return <Badge dot>Switched off</Badge>
  if (i.status === 'connected') return <Badge tone="success" dot>Connected</Badge>
  if (i.status === 'unverified') return <Badge tone="info" dot>Saved · not checked yet</Badge>
  return <Badge>Not connected</Badge>
}

function CredentialsForm({ integration, onDone, replacing }: { integration: Integration; onDone: () => void; replacing: boolean }) {
  const def = integrationDef(integration.kind)
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(def.fields.filter((f) => f.type === 'text').map((f) => [f.key, integration.settings[f.key] ?? ''])))
  const [settings, setSettings] = useState<Record<string, string>>(() => Object.fromEntries((def.settings ?? []).map((s) => [s.key, integration.settings[s.key] ?? s.default])))
  const [advanced, setAdvanced] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const connect = useApiMutation('integrations.connect', {
    invalidates: [...INV],
    // Only say "connected" when the provider confirmed it; saved-but-unchecked keys say "saved".
    success: (out) => (out.status === 'connected' ? `${def.name} connected` : out.status === 'unverified' ? `${def.name} details saved` : replacing ? `${def.name} details updated` : null),
    onSuccess: onDone
  })

  const main = def.fields.filter((f) => f.required || !f.advanced)
  const extra = def.fields.filter((f) => !f.required && f.advanced)

  const submit = () => {
    const e: Record<string, string> = {}
    for (const f of def.fields) {
      const v = (values[f.key] ?? '').trim()
      const keep = replacing && f.type === 'secret' && integration.credentials[f.key]?.configured
      if (f.required && !v && !keep) e[f.key] = 'Required'
    }
    setErrors(e)
    if (Object.keys(e).length) return
    const credentials = Object.fromEntries(def.fields.filter((f) => f.type === 'secret' && values[f.key]?.trim()).map((f) => [f.key, values[f.key]!.trim()]))
    const textSettings = Object.fromEntries(def.fields.filter((f) => f.type === 'text').map((f) => [f.key, (values[f.key] ?? '').trim()]))
    connect.mutate(
      { kind: def.kind, credentials, settings: { ...textSettings, ...settings } },
      { onError: (err) => 'fieldErrors' in err && setErrors((err as { fieldErrors: Record<string, string> }).fieldErrors) }
    )
  }

  const input = (f: (typeof def.fields)[number]) => {
    const existing = integration.credentials[f.key]
    const keepHint = replacing && f.type === 'secret' && existing?.configured
    return (
      <Field key={f.key} label={f.label} htmlFor={`f-${f.key}`} error={errors[f.key]} hint={keepHint ? `Leave empty to keep the current one (${existing.hint}).` : f.help} optional={!f.required}>
        <Input
          id={`f-${f.key}`}
          type={f.type === 'secret' ? 'password' : 'text'}
          autoComplete="off"
          spellCheck={false}
          value={values[f.key] ?? ''}
          onChange={(e) => (setValues((v) => ({ ...v, [f.key]: e.target.value })), setErrors((x) => ({ ...x, [f.key]: '' })))}
          placeholder={keepHint ? '••••••••••••' : f.placeholder}
          aria-invalid={!!errors[f.key]}
          className={f.type === 'secret' ? 'font-mono' : undefined}
        />
      </Field>
    )
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      noValidate
    >
      {main.map(input)}
      {(def.settings ?? []).map((s) => (
        <Field key={s.key} label={s.label} htmlFor={`s-${s.key}`}>
          <Select id={`s-${s.key}`} value={settings[s.key]} onChange={(e) => setSettings((v) => ({ ...v, [s.key]: e.target.value }))}>
            {/* A model typed in AI settings isn't in the list: keep it instead of silently changing it. */}
            {[...new Set([...s.options, settings[s.key]!])].filter(Boolean).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </Select>
        </Field>
      ))}
      {extra.length ? (
        <div>
          <button type="button" onClick={() => setAdvanced((a) => !a)} className="flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg" aria-expanded={advanced}>
            <ChevronDown className={cn('size-3.5 transition-transform', advanced && 'rotate-180')} />
            Advanced
          </button>
          {advanced ? <div className="mt-3 flex flex-col gap-4">{extra.map(input)}</div> : null}
        </div>
      ) : null}
      <div className="flex justify-end gap-2 pt-1">
        {replacing ? (
          <Button variant="ghost" onClick={onDone} disabled={connect.isPending}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" variant="primary" loading={connect.isPending}>
          {connect.isPending ? (isAvailable('integrations.test') && isLiveIntegration(def.kind) ? 'Checking…' : 'Saving…') : replacing ? 'Save' : `Connect ${def.name}`}
        </Button>
      </div>
    </form>
  )
}

export function IntegrationSheet({ integration, onClose }: { integration: Integration | null; onClose: () => void }) {
  const fmt = useFormat()
  const [replacing, setReplacing] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [test, setTest] = useState<TestResult | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const runTest = useApiMutation('integrations.test', { invalidates: ['integrations.list', 'integrations.activity'], onSuccess: setTest, silent: true })
  const toggle = useApiMutation('integrations.setEnabled', { invalidates: [...INV], success: (i) => `${integrationDef(i.kind).name} switched ${i.enabled ? 'on' : 'off'}` })
  const disconnect = useApiMutation('integrations.disconnect', {
    invalidates: [...INV],
    success: (i) => `${integrationDef(i.kind).name} disconnected`,
    onSuccess: () => (setConfirmDisconnect(false), onClose())
  })

  if (!integration) return null
  const def = integrationDef(integration.kind)
  // "Saved" covers keys that are stored but not yet checked with the provider (Phase 2).
  const connected = integration.status === 'connected' || integration.status === 'unverified'
  const canTest = isAvailable('integrations.test') && isLiveIntegration(integration.kind)
  const secrets = def.fields.filter((f) => f.type === 'secret')

  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} title={def.name} description={def.summary}>
      <div className="flex flex-col gap-5 p-5">
        {def.notice ? <Notice tone="info">{def.notice}</Notice> : null}

        {!connected ? (
          <>
            {integration.status === 'error' && integration.lastError ? <Notice tone="danger">{integration.lastError}</Notice> : null}
            {/* Keys saved but no account chosen yet: offer the accounts this token can see. */}
            {integration.status === 'error' && integration.kind === 'meta_ads' && integration.credentials.accessToken?.configured && isAvailable('integrations.choices') ? <Choices integration={integration} quiet /> : null}
            <ol className="flex flex-col gap-2.5">
              {def.steps.map((s, i) => (
                <li key={s} className="flex gap-3 text-[13px]">
                  <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-2xs font-semibold text-fg-muted">{i + 1}</span>
                  <span className="text-fg-muted">{s}</span>
                </li>
              ))}
            </ol>
            <div className="border-t border-line pt-5">
              <CredentialsForm integration={integration} replacing={false} onDone={() => undefined} />
            </div>
          </>
        ) : (
          <>
            <div className="rounded-lg border border-line">
              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">{statusBadge(integration)}</div>
                  <p className="mt-1 truncate text-[13px] text-fg">{integration.account}</p>
                  <p className="text-xs text-fg-subtle">
                    {integration.checkedAt ? `Checked ${fmt.relative(integration.checkedAt)}` : 'Not checked yet'}
                    {integration.lastSyncAt ? ` · Up to date ${fmt.relative(integration.lastSyncAt)}` : ''}
                  </p>
                </div>
                <Switch checked={integration.enabled} onCheckedChange={(enabled) => toggle.mutate({ kind: integration.kind, enabled })} disabled={toggle.isPending} label={`${def.name} on or off`} />
              </div>
              {integration.lastError ? <p className="border-t border-line bg-danger-soft px-3.5 py-2 text-xs text-danger">{integration.lastError}</p> : null}
              {!canTest ? (
                <p className="border-t border-line px-3.5 py-2.5 text-xs leading-relaxed text-fg-muted">
                  Your details are saved securely, but this version of NEXORA can’t check them with {def.name} yet. Automations that need it stay off.
                </p>
              ) : (
                <div className="flex items-start gap-3 border-t border-line px-3.5 py-2.5">
                  <Button size="sm" className="shrink-0" onClick={() => (setTest(null), runTest.mutate({ kind: integration.kind }))} loading={runTest.isPending}>
                    Test connection
                  </Button>
                  {runTest.error ? (
                    <p className="flex min-w-0 gap-1.5 pt-1.5 text-xs text-danger" role="status">
                      <XCircle className="mt-px size-3.5 shrink-0" />
                      <span>{runTest.error.message}</span>
                    </p>
                  ) : test ? (
                    <p className={cn('flex min-w-0 gap-1.5 pt-1.5 text-xs', test.ok ? 'text-success' : 'text-danger')} role="status">
                      {test.ok ? <CheckCircle2 className="mt-px size-3.5 shrink-0" /> : <XCircle className="mt-px size-3.5 shrink-0" />}
                      <span>{test.message}</span>
                    </p>
                  ) : runTest.isPending ? (
                    <Loader2 className="mt-2 size-3.5 animate-spin text-fg-subtle" />
                  ) : null}
                </div>
              )}
            </div>

            {isAvailable('integrations.choices') && integration.kind === 'meta_ads' && integration.status === 'connected' ? <Choices integration={integration} /> : null}

            {integration.notes.map((n) => (
              <Notice key={n.text} tone={n.tone}>
                {n.text}
              </Notice>
            ))}

            {integration.permissions.length && integration.status !== 'unverified' ? <Permissions integration={integration} /> : null}

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">Connection details</h3>
                {!replacing ? (
                  <Button size="sm" variant="ghost" onClick={() => setReplacing(true)}>
                    Edit or replace keys
                  </Button>
                ) : null}
              </div>
              {replacing ? (
                <div className="rounded-lg border border-line p-4">
                  <CredentialsForm integration={integration} replacing onDone={() => setReplacing(false)} />
                </div>
              ) : (
                <dl className="divide-y divide-line rounded-lg border border-line text-[13px]">
                  {secrets.map((f) => {
                    const c = integration.credentials[f.key]
                    return (
                      <div key={f.key} className="flex items-center gap-3 px-3.5 py-2.5">
                        <KeyRound className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                        <dt className="min-w-0 flex-1 text-fg-muted">{f.label}</dt>
                        <dd className="text-right">
                          {c?.configured ? (
                            <>
                              <span className="font-mono text-xs">••••{c.hint?.replace('…', '')}</span>
                              {c.updatedAt ? <span className="block text-2xs text-fg-subtle">Updated {fmt.relative(c.updatedAt)}</span> : null}
                            </>
                          ) : (
                            <span className="text-xs text-fg-subtle">Not set</span>
                          )}
                        </dd>
                      </div>
                    )
                  })}
                  {def.fields
                    .filter((f) => f.type === 'text' && integration.settings[f.key])
                    .map((f) => (
                      <div key={f.key} className="flex items-center gap-3 px-3.5 py-2.5">
                        <dt className="min-w-0 flex-1 pl-6.5 text-fg-muted">{f.label}</dt>
                        <dd className="truncate font-mono text-xs">{integration.settings[f.key]}</dd>
                      </div>
                    ))}
                  {(def.settings ?? []).map((s) => (
                    <div key={s.key} className="flex items-center gap-3 px-3.5 py-2.5">
                      <dt className="min-w-0 flex-1 pl-6.5 text-fg-muted">{s.label}</dt>
                      <dd className="text-xs">{integration.settings[s.key] ?? s.default}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <p className="mt-2 text-xs text-fg-subtle">Keys are stored encrypted on your server and never shown again in full.</p>
            </section>

            {def.category === 'ai' ? (
              <Link href="/settings/ai/" className={buttonClass('secondary', 'md', 'self-start')}>
                Models, limits and usage
              </Link>
            ) : null}

            {integration.webhookUrl && integration.webhookVerifyToken ? <MetaWebhook integration={integration} /> : null}

            {integration.webhookUrl && !integration.webhookVerifyToken ? (
              <section>
                <button type="button" onClick={() => setAdvanced((a) => !a)} className="flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg" aria-expanded={advanced}>
                  <ChevronDown className={cn('size-3.5 transition-transform', advanced && 'rotate-180')} />
                  Advanced
                </button>
                {advanced ? (
                  <div className="mt-3">
                    <Field label="Event address" hint={`${def.name} sends new events here. NEXORA sets this up when you connect; you only need it if support asks.`}>
                      <div className="flex gap-2">
                        <Input readOnly value={integration.webhookUrl} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
                        <Button
                          size="icon"
                          aria-label="Copy address"
                          onClick={() => {
                            void navigator.clipboard.writeText(integration.webhookUrl!).then(() => toast.success('Copied'))
                          }}
                        >
                          <Copy />
                        </Button>
                      </div>
                    </Field>
                  </div>
                ) : null}
              </section>
            ) : null}

            {canTest ? <Activity integration={integration} /> : null}

            <div className="border-t border-line pt-4">
              <Button variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setConfirmDisconnect(true)}>
                Disconnect {def.name}
              </Button>
            </div>
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirmDisconnect}
        onOpenChange={setConfirmDisconnect}
        title={`Disconnect ${def.name}?`}
        description="Its keys are deleted from your server. Automations that need it pause until you connect again; your data and history stay."
        confirmLabel="Disconnect"
        tone="danger"
        loading={disconnect.isPending}
        onConfirm={() => disconnect.mutate({ kind: integration.kind })}
      />
    </Sheet>
  )
}

function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <Input readOnly value={value} aria-label={label} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
        <Button
          size="icon"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={() =>
            void navigator.clipboard?.writeText(value).then(
              () => toast.success('Copied'),
              () => toast.error('Copying isn’t allowed here. Select the text and copy it yourself.')
            )
          }
        >
          <Copy />
        </Button>
      </div>
    </Field>
  )
}

/** Meta only sends messages after the owner pastes these two values into the Meta app. */
function MetaWebhook({ integration }: { integration: Integration }) {
  const def = integrationDef(integration.kind)
  const local = /^https?:\/\/(localhost|127\.|10\.|192\.168\.)/.test(integration.webhookUrl ?? '') || integration.webhookUrl?.startsWith('http://')
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-fg-subtle">Receive messages</h3>
      <div className="flex flex-col gap-3 rounded-lg border border-line p-3.5">
        <p className="text-xs leading-relaxed text-fg-muted">{def.steps.at(-1)}</p>
        <CopyField label="Address (callback URL)" value={integration.webhookUrl!} />
        <CopyField label="Verify token" value={integration.webhookVerifyToken!} />
        {local ? <Notice tone="warning">Meta can’t reach this address: it needs a public one that starts with https. Messages can only arrive once NEXORA runs on such an address.</Notice> : null}
      </div>
    </section>
  )
}

/** Accounts to use (Meta: ad account, Page, Instagram), listed from what the provider reports for these keys. */
function Choices({ integration, quiet = false }: { integration: Integration; quiet?: boolean }) {
  const def = integrationDef(integration.kind)
  const choices = useApi('integrations.choices', { kind: integration.kind })
  const save = useApiMutation('integrations.connect', {
    invalidates: [...INV, 'integrations.choices', 'ads.overview', 'ads.campaigns'],
    success: (out) => (out.status === 'connected' ? 'Saved and checked with Meta' : null)
  })
  if (choices.isLoading) return <Loader2 className="size-3.5 animate-spin text-fg-subtle" />
  // quiet: the connection error is already shown above; don't repeat it.
  if (choices.error) return quiet ? null : <p className="text-xs text-danger">{choices.error.message}</p>
  if (!choices.data?.length) return null
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-fg-subtle">Use these accounts</h3>
      <div className="flex flex-col gap-3 rounded-lg border border-line p-3.5">
        {choices.data.map((c) => (
          <Field key={c.key} label={c.label} htmlFor={`choice-${c.key}`} hint={!c.options.length ? `This token can’t see any ${c.label.toLowerCase()}.` : undefined}>
            <Select
              id={`choice-${c.key}`}
              value={c.value ?? ''}
              disabled={save.isPending || !c.options.length}
              onChange={(e) => e.target.value && save.mutate({ kind: def.kind, credentials: {}, settings: { [c.key]: e.target.value } })}
            >
              {!c.value ? <option value="">Choose…</option> : null}
              {c.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                  {o.detail ? ` · ${o.detail}` : ''}
                </option>
              ))}
            </Select>
          </Field>
        ))}
        {save.isPending ? (
          <p className="flex items-center gap-1.5 text-xs text-fg-muted">
            <Loader2 className="size-3.5 animate-spin" /> Checking with Meta…
          </p>
        ) : null}
      </div>
    </section>
  )
}

/** What the provider allowed NEXORA to do, as the provider reported it at the last check. */
function Permissions({ integration }: { integration: Integration }) {
  return (
    <section>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-fg-subtle">Access</h3>
      <ul className="divide-y divide-line rounded-lg border border-line text-[13px]">
        {integration.permissions.map((p) => (
          <li key={p.label} className="flex items-center gap-2.5 px-3.5 py-2">
            {p.granted === true ? (
              <Check className="size-3.5 shrink-0 text-success" aria-label="Allowed" />
            ) : p.granted === false ? (
              <X className="size-3.5 shrink-0 text-danger" aria-label="Not allowed" />
            ) : (
              <Minus className="size-3.5 shrink-0 text-fg-subtle" aria-label="Not checked yet" />
            )}
            <span className={cn('flex-1', p.granted === false ? 'text-fg' : 'text-fg-muted')}>{p.label}</span>
            {p.granted === false ? <span className="text-2xs text-danger">Not allowed</span> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Recent history of the connection, in plain language. */
function Activity({ integration }: { integration: Integration }) {
  const fmt = useFormat()
  const [open, setOpen] = useState(false)
  const activity = useApi('integrations.activity', { kind: integration.kind }, { enabled: open })
  return (
    <section>
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 text-xs font-medium text-fg-muted hover:text-fg" aria-expanded={open}>
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        Recent activity
      </button>
      {open ? (
        <div className="mt-3">
          {activity.isLoading ? (
            <Loader2 className="size-3.5 animate-spin text-fg-subtle" />
          ) : activity.error ? (
            <p className="text-xs text-danger">{activity.error.message}</p>
          ) : !activity.data?.length ? (
            <p className="text-xs text-fg-subtle">Nothing yet.</p>
          ) : (
            <ol className="flex max-h-64 flex-col gap-1.5 overflow-y-auto text-xs">
              {activity.data.slice(0, 20).map((a, i) => (
                <li key={`${a.at}-${i}`} className="flex gap-2">
                  {a.ok ? <CheckCircle2 className="mt-px size-3.5 shrink-0 text-success" /> : <XCircle className="mt-px size-3.5 shrink-0 text-danger" />}
                  <span className="min-w-0 flex-1 text-fg-muted">{a.text}</span>
                  <time className="shrink-0 text-fg-subtle" dateTime={a.at}>
                    {fmt.relative(a.at)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : null}
    </section>
  )
}
