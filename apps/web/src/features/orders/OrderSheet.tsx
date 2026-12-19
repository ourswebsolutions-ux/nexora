'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, CircleCheck, MapPin, MessageCircle, Phone, RotateCw, Truck, XCircle } from 'lucide-react'
import { Address, type Order } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, Sheet, Skeleton, Textarea, buttonClass, cn } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { useFormat } from '@/lib/format'
import { ConfirmationBadge, FLAG_LABEL, FulfillmentBadge, RISK } from './status'

const INVALIDATES = ['orders.list', 'orders.counts', 'orders.get', 'dashboard.summary', 'dashboard.activity'] as const

function AddressDialog({ order, open, onOpenChange }: { order: Order; open: boolean; onOpenChange: (o: boolean) => void }) {
  const form = useForm(Address, order.shippingAddress)
  const { values, set, errors } = form
  const save = useApiMutation('orders.updateAddress', { invalidates: [...INVALIDATES], success: 'Address updated', onSuccess: () => onOpenChange(false) })
  const field = (key: keyof Address, label: string, opts: { optional?: boolean; auto?: string; hint?: string } = {}) => (
    <Field label={label} htmlFor={`addr-${key}`} error={errors[key]} optional={opts.optional} hint={opts.hint}>
      <Input id={`addr-${key}`} value={values[key]} onChange={(e) => set(key, e.target.value)} aria-invalid={!!errors[key]} autoComplete={opts.auto} />
    </Field>
  )
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Edit delivery address"
      description="The change is saved to the order in Shopify."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => {
              const address = form.validate()
              if (address) save.mutate({ id: order.id, address }, { onError: form.applyServerError })
            }}
          >
            Save address
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">{field('name', 'Name', { auto: 'name' })}</div>
        <div className="sm:col-span-2">{field('address1', 'Street address', { auto: 'address-line1' })}</div>
        <div className="sm:col-span-2">{field('address2', 'Apartment, suite', { optional: true, auto: 'address-line2' })}</div>
        {field('city', 'City', { auto: 'address-level2' })}
        {field('province', 'Region', { optional: true, auto: 'address-level1', hint: 'If you change it, use the short code, like CA.' })}
        {field('zip', 'Postcode', { optional: true, auto: 'postal-code' })}
        {field('country', 'Country', { auto: 'country', hint: 'If you change it, use the two-letter code, like GB.' })}
        <div className="sm:col-span-2">{field('phone', 'Phone', { optional: true, auto: 'tel', hint: 'With the country code, like +44 7700 900123.' })}</div>
      </div>
    </Dialog>
  )
}

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('border-b border-line px-5 py-4 last:border-0', className)}>
      <h3 className="mb-2.5 text-xs font-medium uppercase tracking-wider text-fg-subtle">{title}</h3>
      {children}
    </section>
  )
}

export function OrderSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const fmt = useFormat()
  const q = useApi('orders.get', { id: id ?? '' }, { enabled: !!id })
  const o = q.data && q.data.id === id ? q.data : undefined
  const [cancelOpen, setCancelOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [addressOpen, setAddressOpen] = useState(false)

  const confirm = useApiMutation('orders.confirm', { invalidates: [...INVALIDATES], success: 'Order confirmed' })
  const cancel = useApiMutation('orders.cancel', {
    invalidates: [...INVALIDATES],
    // Shopify cancels in the background: only say "cancelled" once it has confirmed.
    success: (o) => (o.confirmation === 'cancelled' ? 'Order cancelled' : 'Shopify is still cancelling this order. It will show as cancelled here once Shopify finishes.'),
    onSuccess: () => (setCancelOpen(false), setReason(''))
  })
  const resend = useApiMutation('orders.resendConfirmation', { invalidates: [...INVALIDATES], success: 'Confirmation request sent again' })

  const open = !!id
  const canAct = o && o.confirmation !== 'cancelled'
  const notShipped = o?.fulfillment === 'unfulfilled'

  return (
    <Sheet
      open={open}
      onOpenChange={(v) => !v && onClose()}
      title={o ? `Order ${o.number}` : 'Order'}
      description={o ? `${fmt.dateTime(o.createdAt)} · ${o.paymentMethod === 'cod' ? 'Cash on delivery' : 'Paid online'}` : undefined}
      footer={
        o && canAct ? (
          <>
            {notShipped ? (
              <Button variant="ghost" className="mr-auto text-danger hover:bg-danger-soft hover:text-danger" onClick={() => setCancelOpen(true)}>
                <XCircle />
                Cancel order
              </Button>
            ) : null}
            {o.confirmation !== 'confirmed' ? (
              <>
                <Button onClick={() => resend.mutate({ id: o.id })} loading={resend.isPending}>
                  <RotateCw />
                  Ask again
                </Button>
                <Button variant="primary" onClick={() => confirm.mutate({ id: o.id })} loading={confirm.isPending}>
                  <CircleCheck />
                  Mark confirmed
                </Button>
              </>
            ) : null}
          </>
        ) : undefined
      }
    >
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} className="py-16" />
      ) : !o ? (
        <div className="space-y-3 p-5">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-24" />
          <Skeleton className="h-32" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-5 py-3.5">
            <ConfirmationBadge status={o.confirmation} />
            <FulfillmentBadge status={o.fulfillment} />
            {o.risk !== 'low' ? (
              <Badge tone={RISK[o.risk].tone}>
                <AlertTriangle className="size-3" aria-hidden />
                {RISK[o.risk].label}
              </Badge>
            ) : null}
            {o.flags.map((f) => (
              <Badge key={f} tone={f === 'duplicate' || f === 'suspicious' ? 'warning' : 'neutral'}>
                {FLAG_LABEL[f]}
              </Badge>
            ))}
          </div>

          <Section title="Customer">
            <p className="text-[13px] font-medium text-fg">{o.customer.name}</p>
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-fg-muted">
              {o.customer.phone ? (
                <span className="inline-flex items-center gap-1.5">
                  <Phone className="size-3.5" aria-hidden />
                  {o.customer.phone}
                </span>
              ) : null}
              {o.customer.email ? <span>{o.customer.email}</span> : null}
            </div>
            {o.conversationId ? (
              <Link href={`/inbox/?id=${o.conversationId}`} className={cn(buttonClass('secondary', 'sm'), 'mt-3')}>
                <MessageCircle />
                Open conversation
              </Link>
            ) : null}
          </Section>

          <Section title="Items">
            <ul className="divide-y divide-line">
              {o.items.map((it, i) => (
                <li key={i} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                  <span className="min-w-0 truncate">
                    {it.title}
                    {it.variant ? <span className="text-fg-muted"> · {it.variant}</span> : null}
                    <span className="text-fg-subtle"> × {it.quantity}</span>
                  </span>
                  <span className="tabular-nums">{fmt.money(it.price * it.quantity)}</span>
                </li>
              ))}
            </ul>
            <dl className="mt-2 space-y-1 border-t border-line pt-2 text-[13px]">
              <div className="flex justify-between text-fg-muted">
                <dt>Subtotal</dt>
                <dd className="tabular-nums">{fmt.money(o.subtotal)}</dd>
              </div>
              <div className="flex justify-between text-fg-muted">
                <dt>Shipping</dt>
                <dd className="tabular-nums">{o.shipping ? fmt.money(o.shipping) : 'Free'}</dd>
              </div>
              <div className="flex justify-between font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums">{fmt.money(o.total)}</dd>
              </div>
            </dl>
          </Section>

          <Section title="Delivery">
            <div className="flex items-start justify-between gap-3">
              {/* Some orders (pickup, digital, or a store with no address) arrive without one. */}
              {![o.shippingAddress.name, o.shippingAddress.address1, o.shippingAddress.city, o.shippingAddress.country].some(Boolean) ? (
                <p className="text-[13px] text-fg-muted">No delivery address</p>
              ) : (
                <address className="flex gap-2 text-[13px] not-italic text-fg">
                  <MapPin className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                  <span>
                    {o.shippingAddress.name}
                    <br />
                    {o.shippingAddress.address1}
                    {o.shippingAddress.address2 ? `, ${o.shippingAddress.address2}` : ''}
                    <br />
                    {[o.shippingAddress.city, o.shippingAddress.province, o.shippingAddress.zip].filter(Boolean).join(', ')}
                    <br />
                    {o.shippingAddress.country}
                  </span>
                </address>
              )}
              {canAct && notShipped ? (
                <Button size="sm" onClick={() => setAddressOpen(true)}>
                  Edit
                </Button>
              ) : null}
            </div>
            {o.tracking ? (
              <div className="mt-3 flex items-center gap-2 rounded-lg bg-subtle px-3 py-2 text-[13px]">
                <Truck className="size-4 text-fg-subtle" aria-hidden />
                <span className="text-fg">{o.tracking.company}</span>
                <span className="font-mono text-xs text-fg-muted">{o.tracking.number}</span>
                <Badge className="ml-auto">{o.tracking.status}</Badge>
              </div>
            ) : null}
          </Section>

          <Section title="Timeline">
            {o.timeline.length === 0 ? <p className="text-[13px] text-fg-muted">Nothing has happened yet.</p> : null}
            <ol className="relative ml-1.5 space-y-3 border-l border-line pl-4 empty:hidden">
              {[...o.timeline].reverse().map((t, i) => (
                <li key={i} className="relative">
                  <span
                    className={cn(
                      'absolute -left-[21px] top-1.5 size-2 rounded-full ring-4 ring-surface',
                      t.kind === 'error' ? 'bg-danger' : t.kind === 'reply' ? 'bg-success' : t.kind === 'status' ? 'bg-accent' : 'bg-line-strong'
                    )}
                    aria-hidden
                  />
                  <p className="text-[13px] text-fg">{t.text}</p>
                  <time className="text-xs text-fg-subtle" dateTime={t.at}>
                    {fmt.dateTime(t.at)}
                  </time>
                </li>
              ))}
            </ol>
          </Section>

          <ConfirmDialog
            open={cancelOpen}
            onOpenChange={setCancelOpen}
            title={`Cancel order ${o.number}?`}
            description={`The order is cancelled in Shopify and its items go back into stock. The customer isn’t e-mailed.${o.paymentMethod === 'prepaid' ? ' NEXORA doesn’t refund payments: if the customer already paid, refund it in Shopify.' : ''}`}
            confirmLabel="Cancel order"
            tone="danger"
            loading={cancel.isPending}
            onConfirm={() => cancel.mutate({ id: o.id, reason })}
          >
            <Field label="Reason" htmlFor="cancel-reason" optional>
              <Textarea id="cancel-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer asked to cancel" />
            </Field>
          </ConfirmDialog>
          {addressOpen ? <AddressDialog order={o} open={addressOpen} onOpenChange={setAddressOpen} /> : null}
        </>
      )}
    </Sheet>
  )
}
