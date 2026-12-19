'use client'

import { useState } from 'react'
import { MoreHorizontal, Pencil, Plus, Receipt, Trash2 } from 'lucide-react'
import { EXPENSE_CATEGORIES, ExpenseInput, type CostSettings, type EndpointId, type Expense, type OrderCost, type ProductCost } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, Input, Menu, MenuContent, MenuItem, MenuTrigger, Panel, PanelHeader, Segmented, Select, Skeleton, TD, TH, THead, TR, Table } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { useFormat } from '@/lib/format'
import { toDay } from '@/lib/range'
import { EXPENSE_LABEL } from './labels'

const CHANGED: EndpointId[] = ['analytics.report', 'dashboard.summary']

const ORDER_COSTS: { key: keyof CostSettings; label: string; hint: string; required?: boolean }[] = [
  { key: 'shipping', label: 'Shipping', hint: 'What you pay to send an order. Enter 0 if it costs you nothing.', required: true },
  { key: 'codFee', label: 'Cash-on-delivery fee', hint: 'What the courier keeps. Only for cash-on-delivery orders.' },
  { key: 'paymentFee', label: 'Online payment fee', hint: 'What the card or wallet provider keeps. Only for orders paid online.' },
  { key: 'other', label: 'Anything else per order', hint: 'For example a box or a gift card.' }
]

type Draft = Record<keyof CostSettings, { perOrder: string; percent: string }>
const toDraft = (c: CostSettings): Draft => Object.fromEntries(ORDER_COSTS.map(({ key }) => [key, { perOrder: c[key] ? String(c[key].perOrder) : '', percent: c[key] ? String(c[key].percent) : '' }])) as Draft
/** Both fields empty: the owner hasn't said. Anything else is an answer, zero included. */
const toCost = (d: { perOrder: string; percent: string }): OrderCost | null => (d.perOrder === '' && d.percent === '' ? null : { perOrder: Number(d.perOrder || 0), percent: Number(d.percent || 0) })

function OrderCosts() {
  const q = useApi('analytics.costs', {})
  if (q.isError) return <Panel><ErrorState error={q.error} onRetry={() => q.refetch()} /></Panel>
  if (!q.data) return <Skeleton className="h-72 rounded-xl" />
  return <OrderCostsForm initial={q.data} />
}

function OrderCostsForm({ initial }: { initial: CostSettings }) {
  const fmt = useFormat()
  const [draft, setDraft] = useState(() => toDraft(initial))
  const save = useApiMutation('analytics.updateCosts', { invalidates: ['analytics.costs', ...CHANGED], success: 'Costs saved', onSuccess: (o) => setDraft(toDraft(o)) })
  const next = Object.fromEntries(ORDER_COSTS.map(({ key }) => [key, toCost(draft[key])])) as CostSettings
  const bad = Object.values(next).some((c) => c && (!(c.perOrder >= 0) || !(c.percent >= 0) || c.percent > 100))
  const dirty = JSON.stringify(next) !== JSON.stringify(toCosts(initial))
  const set = (key: keyof CostSettings, part: 'perOrder' | 'percent', v: string) => setDraft((d) => ({ ...d, [key]: { ...d[key], [part]: v } }))
  return (
    <Panel>
      <PanelHeader title="Costs per order" description="Leave a line empty if you don’t know it yet." />
      <div className="divide-y divide-line border-t border-line">
        {ORDER_COSTS.map((c) => (
          <div key={c.key} className="grid gap-x-6 gap-y-2 px-4 py-3 sm:grid-cols-[1fr_auto] sm:items-center">
            <div>
              <p className="flex items-center gap-2 text-[13px] font-medium">
                {c.label}
                {c.required && !initial[c.key] ? <Badge tone="warning">Needed for net profit</Badge> : null}
              </p>
              <p className="text-xs text-fg-muted">{c.hint}</p>
            </div>
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <Input type="number" inputMode="decimal" min={0} step="any" value={draft[c.key].perOrder} onChange={(e) => set(c.key, 'perOrder', e.target.value)} className="w-24 text-right tabular-nums" placeholder="—" aria-label={`${c.label}, ${fmt.currency} per order`} />
              {fmt.currency} +
              <Input type="number" inputMode="decimal" min={0} max={100} step="any" value={draft[c.key].percent} onChange={(e) => set(c.key, 'percent', e.target.value)} className="w-20 text-right tabular-nums" placeholder="—" aria-label={`${c.label}, percent of the order`} />% of the order
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-end gap-2 rounded-b-xl border-t border-line bg-subtle px-4 py-3">
        {bad ? <span className="mr-auto text-xs text-danger">Enter amounts of 0 or more, and at most 100%.</span> : dirty ? <span className="mr-auto text-xs text-fg-muted">Unsaved changes</span> : null}
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setDraft(toDraft(initial))}>
          Discard
        </Button>
        <Button variant="primary" disabled={!dirty || bad} loading={save.isPending} onClick={() => save.mutate(next)}>
          Save costs
        </Button>
      </div>
    </Panel>
  )
}
const toCosts = (c: CostSettings): CostSettings => ({ shipping: c.shipping, codFee: c.codFee, paymentFee: c.paymentFee, other: c.other })

function ProductCostRow({ p }: { p: ProductCost }) {
  const fmt = useFormat()
  const [value, setValue] = useState(p.ownerCost === null ? '' : String(p.ownerCost))
  const save = useApiMutation('analytics.setProductCost', { invalidates: ['analytics.productCosts', ...CHANGED], success: 'Cost saved' })
  const cost = value === '' ? null : Number(value)
  const dirty = cost !== p.ownerCost
  const valid = cost === null || cost >= 0
  return (
    <TR>
      <TD className="max-w-40 truncate sm:max-w-72 font-medium text-fg">{p.title}</TD>
      <TD align="right">{fmt.number(p.sold)}</TD>
      <TD align="right" className="hidden sm:table-cell">{fmt.money(p.price)}</TD>
      <TD align="right">
        {p.storeCost !== null ? (
          <span>
            {fmt.money(p.storeCost)} <span className="text-2xs text-fg-subtle">from your store</span>
          </span>
        ) : (
          <form
            className="flex items-center justify-end gap-1.5 py-1"
            onSubmit={(e) => {
              e.preventDefault()
              if (dirty && valid) save.mutate({ variantId: p.variantId, cost })
            }}
          >
            <Input type="number" inputMode="decimal" min={0} step="any" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Not entered" className="h-7.5 w-28 text-right tabular-nums" aria-label={`Cost of ${p.title}`} />
            <Button type="submit" size="sm" variant={dirty ? 'primary' : 'secondary'} disabled={!dirty || !valid} loading={save.isPending}>
              Save
            </Button>
          </form>
        )}
      </TD>
    </TR>
  )
}

function ProductCosts() {
  const [show, setShow] = useState<'missing' | 'all'>('missing')
  const q = useApi('analytics.productCosts', { show })
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Product costs"
        description="What one piece costs you. “Cost per item” in Shopify is used when it is filled in there."
        actions={<Segmented size="sm" label="Show" value={show} onChange={setShow} options={[{ value: 'missing', label: 'Missing' }, { value: 'all', label: 'All' }]} />}
      />
      <div className="border-t border-line">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <Skeleton className="m-4 h-24" />
        ) : q.data.length ? (
          <div className="max-h-[440px] overflow-y-auto">
            <Table>
              <THead>
                <tr>
                  <TH>Product</TH>
                  <TH align="right"><span className="sm:hidden">Sold</span><span className="hidden sm:inline">Sold in 90 days</span></TH>
                  <TH align="right" className="hidden sm:table-cell">Price</TH>
                  <TH align="right">Cost per piece</TH>
                </tr>
              </THead>
              <tbody>
                {q.data.map((p) => (
                  <ProductCostRow key={`${p.variantId}:${p.ownerCost}`} p={p} />
                ))}
              </tbody>
            </Table>
          </div>
        ) : (
          <p className="px-4 py-4 text-[13px] text-fg-muted">{show === 'missing' ? 'Every product has a cost.' : 'Your products appear here once your store is connected.'}</p>
        )}
      </div>
    </Panel>
  )
}

function ExpenseDialog({ item, onClose }: { item: Expense | null; onClose: () => void }) {
  const fmt = useFormat()
  const form = useForm(ExpenseInput, item ? { label: item.label, category: item.category, amount: item.amount, repeats: item.repeats, startsOn: item.startsOn, endsOn: item.endsOn } : { label: '', category: 'other', amount: 0, repeats: 'monthly', startsOn: toDay(new Date()), endsOn: null })
  const { values, set, errors } = form
  const [amount, setAmount] = useState(item ? String(item.amount) : '')
  const opts = { invalidates: ['analytics.expenses' as const, ...CHANGED], success: 'Expense saved', onSuccess: onClose }
  const create = useApiMutation('analytics.createExpense', opts)
  const update = useApiMutation('analytics.updateExpense', opts)
  const monthly = values.repeats === 'monthly'
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={item ? 'Edit expense' : 'Add an expense'}
      description="Costs that don’t belong to one order, like rent or software."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={create.isPending || update.isPending}
            onClick={() => {
              const d = form.validate()
              if (!d) return
              const data = monthly ? d : { ...d, endsOn: null }
              if (item) update.mutate({ ...data, id: item.id })
              else create.mutate(data)
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="ex-label" error={errors.label} className="sm:col-span-2">
          <Input id="ex-label" value={values.label} onChange={(e) => set('label', e.target.value)} placeholder="e.g. Studio rent" />
        </Field>
        <Field label={`Amount (${fmt.currency})`} htmlFor="ex-amount" error={errors.amount}>
          <Input id="ex-amount" type="number" inputMode="decimal" min={0} step="any" value={amount} onChange={(e) => (setAmount(e.target.value), set('amount', Number(e.target.value)))} />
        </Field>
        <Field label="Type" htmlFor="ex-cat">
          <Select id="ex-cat" value={values.category} onChange={(e) => set('category', e.target.value as Expense['category'])}>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {EXPENSE_LABEL[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="How often" className="sm:col-span-2" hint={monthly ? 'Spread evenly over the days of each month.' : 'Counted in full on its day.'}>
          <Segmented label="How often" value={values.repeats} onChange={(v) => set('repeats', v)} options={[{ value: 'monthly', label: 'Every month' }, { value: 'once', label: 'Once' }]} />
        </Field>
        <Field label={monthly ? 'Starts on' : 'Day'} htmlFor="ex-from" error={errors.startsOn}>
          <Input id="ex-from" type="date" value={values.startsOn} onChange={(e) => set('startsOn', e.target.value)} />
        </Field>
        {monthly ? (
          <Field label="Ends on" htmlFor="ex-to" optional error={errors.endsOn}>
            <Input id="ex-to" type="date" value={values.endsOn ?? ''} min={values.startsOn} onChange={(e) => set('endsOn', e.target.value || null)} />
          </Field>
        ) : null}
      </div>
    </Dialog>
  )
}

function Expenses() {
  const fmt = useFormat()
  const q = useApi('analytics.expenses', {})
  const [editing, setEditing] = useState<Expense | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Expense | null>(null)
  const del = useApiMutation('analytics.deleteExpense', { invalidates: ['analytics.expenses', ...CHANGED], success: 'Expense removed', onSuccess: () => setDeleting(null) })
  const add = (
    <Button size="sm" onClick={() => setEditing('new')}>
      <Plus />
      Add
    </Button>
  )
  return (
    <Panel>
      <PanelHeader title="Other expenses" description="Rent, salaries, software." actions={q.data?.length ? add : null} />
      <div className="border-t border-line">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <Skeleton className="m-4 h-16" />
        ) : q.data.length ? (
          <ul className="divide-y divide-line">
            {q.data.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{e.label}</p>
                  <p className="text-xs text-fg-muted">
                    {EXPENSE_LABEL[e.category]} · {e.repeats === 'once' ? fmt.day(e.startsOn, 'long') : `every month since ${fmt.day(e.startsOn, 'long')}${e.endsOn ? ` until ${fmt.day(e.endsOn, 'long')}` : ''}`}
                  </p>
                </div>
                <span className="text-[13px] tabular-nums">{fmt.money(e.amount)}</span>
                <Menu>
                  <MenuTrigger asChild>
                    <Button size="icon-sm" variant="ghost" aria-label={`Options for ${e.label}`}>
                      <MoreHorizontal />
                    </Button>
                  </MenuTrigger>
                  <MenuContent>
                    <MenuItem icon={<Pencil />} onSelect={() => setEditing(e)}>
                      Edit
                    </MenuItem>
                    <MenuItem icon={<Trash2 />} danger onSelect={() => setDeleting(e)}>
                      Remove
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact icon={<Receipt />} title="No expenses yet" description="Without them, net profit only counts product, shipping, payment and ad costs." action={add} />
        )}
      </div>
      {editing ? <ExpenseDialog item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmDialog open={!!deleting} onOpenChange={(v) => !v && setDeleting(null)} title="Remove this expense?" description={deleting ? `“${deleting.label}” will no longer count, also in past periods. To stop it from a certain day, edit it and set an end date.` : undefined} confirmLabel="Remove" tone="danger" loading={del.isPending} onConfirm={() => deleting && del.mutate({ id: deleting.id })} />
    </Panel>
  )
}

export function Costs() {
  return (
    <div className="space-y-4">
      <ProductCosts />
      <OrderCosts />
      <Expenses />
    </div>
  )
}
