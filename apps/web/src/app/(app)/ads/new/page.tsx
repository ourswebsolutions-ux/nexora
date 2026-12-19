'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Check, Film, ImageIcon, Loader2, Sparkles, Upload, X } from 'lucide-react'
import { AdBrief, type AdCopy, type CampaignObjective, type MediaAsset } from '@nexora/shared'
import { Badge, Button, Field, Input, PageHeader, Panel, Select, Skeleton, Textarea, buttonClass, cn } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'
import { ConnectPrompt, Notice, useConnected } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { isAvailable } from '@/lib/api/client'
import { serverFileUrl } from '@/lib/api/http'
import { errorMessage } from '@/lib/api/types'
import { useFormat } from '@/lib/format'
import { COUNTRIES } from '@/lib/locale-data'

const OBJECTIVES: { value: CampaignObjective; label: string; help: string }[] = [
  { value: 'sales', label: 'Get sales', help: 'Show the ad to people likely to buy.' },
  { value: 'traffic', label: 'Get visits', help: 'Send people to your store.' },
  { value: 'engagement', label: 'Get engagement', help: 'Likes, comments and messages.' },
  { value: 'awareness', label: 'Get seen', help: 'Reach as many people as possible.' }
]
const STEPS = ['Product', 'Budget & audience', 'Ad text', 'Review'] as const

function StepNav({ step }: { step: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs" aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          <span className={cn('grid size-5 place-items-center rounded-full text-2xs font-semibold', i < step ? 'bg-accent text-accent-fg' : i === step ? 'bg-accent-soft text-accent ring-1 ring-accent' : 'bg-muted text-fg-subtle')} aria-hidden>
            {i < step ? <Check className="size-3" strokeWidth={3} /> : i + 1}
          </span>
          <span className={cn(i === step ? 'font-semibold text-fg' : 'text-fg-muted')} aria-current={i === step ? 'step' : undefined}>
            {s}
          </span>
          {i < STEPS.length - 1 ? <span className="mx-1 h-px w-6 bg-line" aria-hidden /> : null}
        </li>
      ))}
    </ol>
  )
}

function Choice({ options, value, onChange, label }: { options: string[]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-1.5">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={o === value}
          onClick={() => onChange(o)}
          className={cn('rounded-lg border px-3 py-2 text-left text-[13px] transition-colors', o === value ? 'border-accent bg-accent-soft text-fg' : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg')}
        >
          {o}
        </button>
      ))}
    </div>
  )
}

export default function NewAdPage() {
  const router = useRouter()
  const fmt = useFormat()
  const connected = useConnected()
  const products = useApi('ads.products', {}, { enabled: connected.has('meta_ads') })
  const business = useApi('business.get', {})
  const guard = useApi('ads.guard', {}, { enabled: connected.has('meta_ads') })
  const fileRef = useRef<HTMLInputElement>(null)

  const [step, setStep] = useState(0)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [media, setMedia] = useState<MediaAsset | null>(null)
  const [brief, setBrief] = useState({ productId: '', price: 0, dailyBudget: 20, durationDays: 14, countries: [business.data?.country ?? 'US'], objective: 'sales' as CampaignObjective })
  const [copy, setCopy] = useState<AdCopy | null>(null)
  const [text, setText] = useState({ primaryText: '', headline: '', description: '' })
  const [name, setName] = useState('')

  const product = useMemo(() => products.data?.find((p) => p.id === brief.productId), [products.data, brief.productId])
  const upload = useApiMutation('ads.uploadMedia', { onSuccess: (m) => setMedia(m) })
  const generate = useApiMutation('ads.generateCopy', {
    onSuccess: (c) => {
      setCopy(c)
      setText({ primaryText: c.primaryTexts[0] ?? '', headline: c.headlines[0] ?? '', description: c.descriptions[0] ?? '' })
    }
  })
  const create = useApiMutation('ads.createCampaign', {
    invalidates: ['ads.campaigns', 'ads.overview', 'dashboard.summary'],
    success: (r) => r.message,
    onSuccess: () => router.push('/ads/')
  })

  const aiReady = connected.any('openai', 'gemini', 'claude') && isAvailable('ads.generateCopy')

  const validateStep = (): boolean => {
    const e: Record<string, string> = {}
    if (step === 0) {
      if (!brief.productId) e.productId = 'Choose a product'
      if (!media) e.media = 'Add a photo or video'
    }
    if (step === 1) {
      const r = AdBrief.safeParse({ ...brief, mediaId: media?.id ?? 'x' })
      if (!r.success) for (const i of r.error.issues) e[String(i.path[0])] ??= i.message
    }
    if (step === 2) {
      if (!text.primaryText.trim()) e.primaryText = 'Write or choose the ad text'
      if (!text.headline.trim()) e.headline = 'Write or choose a headline'
      else if (text.headline.length > 60) e.headline = 'Keep the headline under 60 characters'
    }
    if (step === 3 && name.trim().length < 2) e.name = 'Name the campaign'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const next = () => {
    if (!validateStep()) return
    if (step === 1 && !copy && aiReady) generate.mutate({ ...brief, mediaId: media!.id })
    if (step === 2 && !name) setName(`${product?.title ?? 'Product'} — ${new Date().toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}`)
    setStep((s) => Math.min(STEPS.length - 1, s + 1))
  }

  const submit = (action: 'draft' | 'publish') => {
    if (!validateStep() || !media) return
    create.mutate({ ...brief, mediaId: media.id, name: name.trim(), primaryText: text.primaryText, headline: text.headline, description: text.description, action })
  }

  if (!connected.loading && !connected.has('meta_ads')) {
    return (
      <Page width="narrow">
        <ConnectPrompt kinds={['meta_ads']} description="Connect your Meta ad account to create Facebook and Instagram ads." />
      </Page>
    )
  }

  const totalBudget = brief.dailyBudget * brief.durationDays

  return (
    <Page width="narrow">
      <Link href="/ads/" className={cn(buttonClass('ghost', 'sm'), '-ml-2 mb-3')}>
        <ArrowLeft />
        Ads
      </Link>
      <PageHeader title="Create an ad" description="Nothing spends until you choose Publish." />
      <div className="mt-5">
        <StepNav step={step} />
      </div>

      <Panel className="mt-5 p-5">
        {step === 0 ? (
          <div className="flex flex-col gap-5">
            <Field label="Product" htmlFor="product" error={errors.productId}>
              {products.data ? (
                <Select
                  id="product"
                  value={brief.productId}
                  onChange={(e) => {
                    const p = products.data?.find((x) => x.id === e.target.value)
                    setBrief((b) => ({ ...b, productId: e.target.value, price: p?.price ?? b.price }))
                    setCopy(null)
                  }}
                  aria-invalid={!!errors.productId}
                >
                  <option value="">Choose a product…</option>
                  {products.data.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} · {fmt.money(p.price)}
                      {p.available !== null && p.available < 5 ? ` · only ${p.available} left` : ''}
                    </option>
                  ))}
                </Select>
              ) : (
                <Skeleton className="h-8.5" />
              )}
            </Field>
            <Field label="Photo or video" error={errors.media} hint="Square or vertical works best. Photos up to 30 MB, videos up to 1 GB.">
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,video/mp4,video/quicktime"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) upload.mutate({ file: f })
                  e.target.value = ''
                }}
              />
              {media ? (
                <div className="flex items-center gap-3 rounded-lg border border-line bg-subtle p-2.5">
                  <div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-md bg-muted">
                    {media.kind === 'image' ? <img src={serverFileUrl(media.url)} alt="" className="size-full object-cover" /> : <Film className="size-5 text-fg-muted" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{media.name}</p>
                    <p className="text-xs text-fg-muted">
                      {media.kind === 'video' ? 'Video' : 'Image'} · {(media.size / 1024 / 1024).toFixed(1)} MB
                    </p>
                  </div>
                  <Button size="icon-sm" variant="ghost" onClick={() => setMedia(null)} aria-label="Remove file">
                    <X />
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    const f = e.dataTransfer.files[0]
                    if (f) upload.mutate({ file: f })
                  }}
                  className={cn('flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors hover:border-accent hover:bg-accent-soft', errors.media ? 'border-danger' : 'border-line-strong')}
                >
                  {upload.isPending ? <Loader2 className="size-5 animate-spin text-fg-subtle" /> : <Upload className="size-5 text-fg-subtle" aria-hidden />}
                  <span className="text-[13px] font-medium">{upload.isPending ? 'Uploading…' : 'Drop a file here or choose one'}</span>
                  <span className="flex items-center gap-3 text-xs text-fg-subtle">
                    <span className="flex items-center gap-1">
                      <ImageIcon className="size-3.5" /> JPG, PNG
                    </span>
                    <span className="flex items-center gap-1">
                      <Film className="size-3.5" /> MP4, MOV
                    </span>
                  </span>
                </button>
              )}
            </Field>
          </div>
        ) : step === 1 ? (
          <div className="flex flex-col gap-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label={`Price (${fmt.currency})`} htmlFor="price" error={errors.price}>
                <Input id="price" type="number" min={0} step="0.01" value={brief.price || ''} onChange={(e) => setBrief((b) => ({ ...b, price: Number(e.target.value) }))} aria-invalid={!!errors.price} />
              </Field>
              <Field label={`Daily budget (${fmt.currency})`} htmlFor="budget" error={errors.dailyBudget}>
                <Input id="budget" type="number" min={1} value={brief.dailyBudget || ''} onChange={(e) => setBrief((b) => ({ ...b, dailyBudget: Number(e.target.value) }))} aria-invalid={!!errors.dailyBudget} />
              </Field>
              <Field label="Run for" htmlFor="duration" error={errors.durationDays}>
                <Select id="duration" value={brief.durationDays} onChange={(e) => setBrief((b) => ({ ...b, durationDays: Number(e.target.value) }))}>
                  {[3, 7, 14, 30, 60, 90].map((d) => (
                    <option key={d} value={d}>
                      {d} days
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <p className="-mt-2 text-xs text-fg-muted">
              Up to {fmt.money(totalBudget, { cents: false })} in total.
              {guard.data && (guard.data.dailyCap <= 0 || guard.data.monthlyCap <= 0) ? (
                <span className="text-warning"> Set your spending limits on the Ads page before publishing; until then you can create the ad paused.</span>
              ) : guard.data && brief.dailyBudget > guard.data.dailyCap ? (
                <span className="text-danger"> This is above your daily limit of {fmt.money(guard.data.dailyCap, { cents: false })}.</span>
              ) : null}
            </p>
            <Field label="Goal">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Goal">
                {OBJECTIVES.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={brief.objective === o.value}
                    onClick={() => setBrief((b) => ({ ...b, objective: o.value }))}
                    className={cn('rounded-lg border px-3 py-2.5 text-left transition-colors', brief.objective === o.value ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong')}
                  >
                    <span className="block text-[13px] font-medium text-fg">{o.label}</span>
                    <span className="block text-xs text-fg-muted">{o.help}</span>
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Countries" error={errors.countries} hint="Choose where the ad is shown.">
              <div className="flex flex-wrap gap-1.5">
                {COUNTRIES.map(([code, label]) => {
                  const on = brief.countries.includes(code)
                  return (
                    <button
                      key={code}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setBrief((b) => ({ ...b, countries: on ? b.countries.filter((c) => c !== code) : [...b.countries, code] }))}
                      className={cn('h-7 rounded-full border px-2.5 text-xs transition-colors', on ? 'border-accent bg-accent-soft font-medium text-fg' : 'border-line text-fg-muted hover:border-line-strong')}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </Field>
          </div>
        ) : step === 2 ? (
          <div className="flex flex-col gap-5">
            {!aiReady ? (
              <Notice tone="info" action={<Link href="/settings/integrations/?connect=openai" className={buttonClass('secondary', 'sm')}>Add AI</Link>}>
                Write the text yourself, or add an AI provider to get suggestions.
              </Notice>
            ) : generate.isPending ? (
              <div className="flex items-center gap-2 text-[13px] text-fg-muted">
                <Loader2 className="size-4 animate-spin" /> Writing suggestions for {product?.title.toLowerCase()}…
              </div>
            ) : generate.isError ? (
              <Notice tone="warning" action={<Button size="sm" onClick={() => generate.mutate({ ...brief, mediaId: media!.id })}>Try again</Button>}>
                {errorMessage(generate.error)} You can also write the text yourself.
              </Notice>
            ) : copy ? (
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-1.5 text-[13px] text-fg-muted">
                  <Sparkles className="size-4 text-accent" aria-hidden /> Pick a suggestion and edit it if you like.
                </p>
                <Button size="sm" variant="ghost" onClick={() => generate.mutate({ ...brief, mediaId: media!.id })}>
                  Write new ones
                </Button>
              </div>
            ) : (
              <Button onClick={() => generate.mutate({ ...brief, mediaId: media!.id })} className="self-start">
                <Sparkles />
                Write with AI
              </Button>
            )}
            {copy ? <Choice label="Ad text suggestions" options={copy.primaryTexts} value={text.primaryText} onChange={(v) => setText((t) => ({ ...t, primaryText: v }))} /> : null}
            <Field label="Ad text" htmlFor="primaryText" error={errors.primaryText}>
              <Textarea id="primaryText" rows={3} value={text.primaryText} onChange={(e) => setText((t) => ({ ...t, primaryText: e.target.value }))} aria-invalid={!!errors.primaryText} />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Headline" htmlFor="headline" error={errors.headline} hint={`${text.headline.length}/60`}>
                {copy ? (
                  <Select id="headline-pick" aria-label="Headline suggestions" className="mb-1.5" value="" onChange={(e) => e.target.value && setText((t) => ({ ...t, headline: e.target.value }))}>
                    <option value="">Suggestions…</option>
                    {copy.headlines.map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  </Select>
                ) : null}
                <Input id="headline" value={text.headline} onChange={(e) => setText((t) => ({ ...t, headline: e.target.value }))} aria-invalid={!!errors.headline} />
              </Field>
              <Field label="Description" htmlFor="description" optional>
                {copy ? (
                  <Select aria-label="Description suggestions" className="mb-1.5" value="" onChange={(e) => e.target.value && setText((t) => ({ ...t, description: e.target.value }))}>
                    <option value="">Suggestions…</option>
                    {copy.descriptions.map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  </Select>
                ) : null}
                <Input id="description" value={text.description} onChange={(e) => setText((t) => ({ ...t, description: e.target.value }))} />
              </Field>
            </div>
            {copy && (copy.audience || copy.tips.length) ? (
              <div className="rounded-lg border border-line bg-subtle p-3.5">
                {copy.audience ? (
                  <>
                    <p className="text-xs font-medium text-fg">
                      Suggested audience, ages {copy.audience.ageMin} to {copy.audience.ageMax}
                    </p>
                    <p className="mt-1 text-[13px] text-fg-muted">{copy.audience.summary}</p>
                    <div className="mb-3 mt-2 flex flex-wrap gap-1.5">
                      {copy.audience.interests.map((i) => (
                        <Badge key={i}>{i}</Badge>
                      ))}
                    </div>
                  </>
                ) : null}
                {copy.tips.length ? (
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg-muted">
                    {copy.tips.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-[1fr_280px]">
            <div className="flex flex-col gap-4">
              <Field label="Campaign name" htmlFor="name" error={errors.name} hint="Only you see this.">
                <Input id="name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!errors.name} />
              </Field>
              <dl className="divide-y divide-line rounded-lg border border-line text-[13px]">
                {[
                  ['Product', product?.title ?? '—'],
                  ['Price', fmt.money(brief.price)],
                  ['Budget', `${fmt.money(brief.dailyBudget, { cents: false })} a day for ${brief.durationDays} days (up to ${fmt.money(totalBudget, { cents: false })})`],
                  ['Goal', OBJECTIVES.find((o) => o.value === brief.objective)?.label ?? ''],
                  ['Countries', brief.countries.map((c) => COUNTRIES.find(([k]) => k === c)?.[1] ?? c).join(', ')]
                ].map(([k, v]) => (
                  <div key={k} className="flex gap-3 px-3 py-2">
                    <dt className="w-24 shrink-0 text-fg-muted">{k}</dt>
                    <dd className="min-w-0 text-fg">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-xs text-fg-muted">
                Both choices create the ad in your Meta ad account. <strong className="font-medium text-fg">Create paused</strong> keeps it switched off, so nothing is spent. <strong className="font-medium text-fg">Publish</strong> switches it on: Meta reviews it first, and it is only allowed within your spending limits.
              </p>
            </div>
            <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-sm" aria-label="Ad preview">
              <div className="flex items-center gap-2 px-3 py-2.5">
                <span className="grid size-7 place-items-center rounded-full bg-accent text-2xs font-bold text-accent-fg">{business.data?.name.slice(0, 1)}</span>
                <span>
                  <span className="block text-xs font-semibold">{business.data?.name}</span>
                  <span className="block text-2xs text-fg-subtle">Sponsored</span>
                </span>
              </div>
              <p className="line-clamp-4 px-3 pb-2.5 text-xs leading-relaxed">{text.primaryText}</p>
              <div className="grid aspect-square place-items-center bg-muted" style={{ background: media?.kind === 'image' ? undefined : product?.imageColor ?? undefined }}>
                {media?.kind === 'image' ? (
                  <img src={serverFileUrl(media.url)} alt="" className="size-full object-cover" />
                ) : media ? (
                  <video src={serverFileUrl(media.url)} muted playsInline preload="metadata" controls className="size-full object-cover" aria-label="Video" />
                ) : (
                  <Film className="size-8 text-white/80" aria-label="Video" />
                )}
              </div>
              <div className="flex items-center gap-2 bg-subtle px-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold">{text.headline}</span>
                  <span className="block truncate text-2xs text-fg-muted">{text.description}</span>
                </span>
                <span className="rounded-md bg-muted px-2.5 py-1 text-2xs font-semibold">Shop now</span>
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 flex items-center justify-between border-t border-line pt-4">
          <Button variant="ghost" onClick={() => (setErrors({}), setStep((s) => Math.max(0, s - 1)))} disabled={step === 0 || create.isPending}>
            Back
          </Button>
          {step < STEPS.length - 1 ? (
            <Button variant="primary" onClick={next} disabled={upload.isPending}>
              Continue
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button onClick={() => submit('draft')} loading={create.isPending && create.variables?.action === 'draft'} disabled={create.isPending}>
                Create paused
              </Button>
              <Button variant="primary" onClick={() => submit('publish')} loading={create.isPending && create.variables?.action === 'publish'} disabled={create.isPending}>
                Publish
              </Button>
            </div>
          )}
        </div>
      </Panel>
    </Page>
  )
}
