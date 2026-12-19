'use client'

import { useState } from 'react'
import type { Campaign, SpendGuard } from '@nexora/shared'
import { Button, Dialog, Field, Input } from '@nexora/ui'
import { Notice } from '@/components/common'
import { useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'

/** Rename a campaign or change its daily budget. Meta confirms the change before it is shown as done. */
export function EditCampaignDialog({ campaign, guard, onClose }: { campaign: Campaign; guard: SpendGuard | undefined; onClose: () => void }) {
  const fmt = useFormat()
  const [name, setName] = useState(campaign.name)
  const [budget, setBudget] = useState(String(campaign.dailyBudget))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const save = useApiMutation('ads.updateCampaign', {
    invalidates: ['ads.overview', 'ads.campaigns', 'dashboard.summary'],
    success: (r) => r.message,
    onSuccess: onClose
  })
  const budgetEditable = campaign.budgetLevel === 'campaign'
  const max = guard && guard.maxBudgetIncreasePct > 0 ? campaign.dailyBudget * (1 + guard.maxBudgetIncreasePct / 100) : null

  const submit = () => {
    const e: Record<string, string> = {}
    const n = name.trim()
    const b = Number(budget)
    if (n.length < 2) e.name = 'Name the campaign'
    if (budgetEditable && (!Number.isFinite(b) || b <= 0)) e.dailyBudget = 'Enter a daily budget'
    setErrors(e)
    if (Object.keys(e).length) return
    const changes = { ...(n !== campaign.name ? { name: n } : {}), ...(budgetEditable && b !== campaign.dailyBudget ? { dailyBudget: b } : {}) }
    if (!Object.keys(changes).length) return onClose()
    save.mutate({ id: campaign.id, ...changes }, { onError: (err) => setErrors((err as { fieldErrors?: Record<string, string> }).fieldErrors ?? {}) })
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Edit campaign"
      description="The change is made in your Meta ad account. NEXORA shows it once Meta confirms it."
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name" htmlFor="campaign-name" error={errors.name}>
          <Input id="campaign-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-invalid={!!errors.name} />
        </Field>
        {budgetEditable ? (
          <Field
            label={`Daily budget (${fmt.currency})`}
            htmlFor="campaign-budget"
            error={errors.dailyBudget}
            hint={max !== null ? `You can raise it to ${fmt.money(Math.floor(max * 100) / 100)} at most in one step (your limit is ${guard?.maxBudgetIncreasePct}%).` : undefined}
          >
            <Input id="campaign-budget" type="number" min={1} step="0.01" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} aria-invalid={!!errors.dailyBudget} />
          </Field>
        ) : (
          <Notice tone="info">This campaign’s budget is set separately for each ad set, so change it in Meta Ads Manager.</Notice>
        )}
      </div>
    </Dialog>
  )
}
