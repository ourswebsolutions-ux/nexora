'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { AlertTriangle, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { OrderStatusFilter, type OrderListItem } from '@nexora/shared'
import { Badge, Button, EmptyState, Input, PageHeader, Panel, Skeleton, TD, TH, THead, TR, Table, Tooltip, buttonClass, cn } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'
import { ConnectPrompt, ErrorState, Notice, useConnected } from '@/components/common'
import { useApi } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'
import { useDebouncedParam, useUrlState } from '@/lib/url-state'
import { OrderSheet } from '@/features/orders/OrderSheet'
import { ConfirmationBadge, FLAG_LABEL, FulfillmentBadge } from '@/features/orders/status'

const TABS: { value: OrderStatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'New' },
  { value: 'awaiting_reply', label: 'Awaiting reply' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'no_response', label: 'No response' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'flagged', label: 'Flagged' }
]
const PAGE_SIZE = 25

function OrdersView() {
  const fmt = useFormat()
  const url = useUrlState()
  const connected = useConnected()
  const parsedStatus = OrderStatusFilter.safeParse(url.get('status'))
  const status: OrderStatusFilter = parsedStatus.success ? parsedStatus.data : 'all'
  const page = Math.max(1, Number(url.get('page')) || 1)
  const openId = url.get('id')
  const [search, setSearch] = useDebouncedParam('search')

  const counts = useApi('orders.counts', {}, { refetchInterval: 60_000 })
  const list = useApi('orders.list', { status, search: url.get('search') ?? '', page, pageSize: PAGE_SIZE }, { refetchInterval: 60_000 })
  const data = list.data
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1
  const noStoreEver = !connected.loading && !connected.has('shopify') && counts.data?.all === 0

  return (
    <Page>
      <PageHeader title="Orders" />

      {!connected.loading && !connected.has('shopify') && !noStoreEver ? (
        <Notice
          className="mt-5"
          action={
            <Link href="/settings/integrations/?connect=shopify" className={buttonClass('secondary', 'sm')}>
              Reconnect
            </Link>
          }
        >
          Shopify is disconnected, so new orders won’t arrive. Orders already here stay available.
        </Notice>
      ) : null}

      {noStoreEver ? (
        <Panel className="mt-6">
          <ConnectPrompt kinds={['shopify']} description="New orders appear here automatically, ready to be confirmed on WhatsApp." />
        </Panel>
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <div className="-mx-1 flex max-w-full gap-0.5 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Order status">
              {TABS.map((t) => {
                const active = t.value === status
                const n = counts.data?.[t.value]
                return (
                  <button
                    key={t.value}
                    role="tab"
                    aria-selected={active}
                    onClick={() => url.set({ status: t.value === 'all' ? null : t.value, page: null })}
                    className={cn(
                      'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors',
                      active ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-fg-muted hover:bg-muted hover:text-fg'
                    )}
                  >
                    {t.label}
                    {n !== undefined ? <span className={cn('text-xs tabular-nums', active ? 'text-fg-muted' : 'text-fg-subtle', t.value === 'flagged' && n > 0 && 'text-warning')}>{fmt.number(n)}</span> : null}
                  </button>
                )
              })}
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Order, name, phone or email" className="pl-8" aria-label="Search orders" />
            </div>
          </div>

          <Panel className={cn('mt-3 overflow-hidden transition-opacity', list.isPlaceholderData && 'opacity-60')}>
            {list.isError && !data ? (
              <ErrorState error={list.error} onRetry={() => list.refetch()} className="py-12" />
            ) : !data ? (
              <div className="space-y-px">
                {Array.from({ length: 8 }, (_, i) => (
                  <Skeleton key={i} className="h-11 rounded-none" />
                ))}
              </div>
            ) : data.items.length === 0 ? (
              <EmptyState compact icon={<Search />} title="No orders found" description={search ? 'Try a different order number, name or phone.' : 'There are no orders with this status.'} />
            ) : (
              <Table>
                <THead>
                  <tr>
                    <TH>Order</TH>
                    <TH className="max-sm:hidden">Customer</TH>
                    <TH align="right">Total</TH>
                    <TH className="max-sm:hidden">Payment</TH>
                    <TH>Confirmation</TH>
                    <TH className="max-md:hidden">Delivery</TH>
                  </tr>
                </THead>
                <tbody>
                  {data.items.map((o: OrderListItem) => {
                    const warn = o.flags.filter((f) => f === 'duplicate' || f === 'suspicious')
                    return (
                      <TR key={o.id} onClick={() => url.set({ id: o.id })} selected={o.id === openId}>
                        <TD>
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-fg">{o.number}</span>
                            {warn.length ? (
                              <Tooltip content={warn.map((f) => FLAG_LABEL[f]).join(', ')}>
                                <AlertTriangle className="size-3.5 text-warning" aria-label={warn.map((f) => FLAG_LABEL[f]).join(', ')} />
                              </Tooltip>
                            ) : null}
                          </div>
                          <div className="max-w-24 truncate text-xs text-fg-subtle sm:max-w-40">
                            {/* On a phone the customer column is hidden: their name comes here. */}
                            <span className="sm:hidden">{o.customer.name} · </span>
                            {fmt.relative(o.createdAt)}
                          </div>
                        </TD>
                        <TD className="max-sm:hidden">
                          <div className="max-w-44 truncate text-fg">{o.customer.name}</div>
                          <div className="text-xs text-fg-subtle">{o.customer.phone ?? o.customer.email ?? '—'}</div>
                        </TD>
                        <TD align="right">
                          <span className="font-medium">{fmt.money(o.total)}</span>
                          <div className="text-xs text-fg-subtle">
                            {o.itemsCount} item{o.itemsCount === 1 ? '' : 's'}
                            {o.paymentMethod === 'cod' ? <span className="sm:hidden"> · COD</span> : null}
                          </div>
                        </TD>
                        <TD className="max-sm:hidden">{o.paymentMethod === 'cod' ? <Badge>Cash on delivery</Badge> : <span className="text-fg-muted">Paid</span>}</TD>
                        <TD>
                          <ConfirmationBadge status={o.confirmation} />
                        </TD>
                        <TD className="max-md:hidden">
                          <FulfillmentBadge status={o.fulfillment} />
                        </TD>
                      </TR>
                    )
                  })}
                </tbody>
              </Table>
            )}
            {data && data.total > PAGE_SIZE ? (
              <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs text-fg-muted">
                <span>
                  {fmt.number((page - 1) * PAGE_SIZE + 1)}–{fmt.number(Math.min(page * PAGE_SIZE, data.total))} of {fmt.number(data.total)}
                </span>
                <div className="flex gap-1">
                  <Button size="icon-sm" variant="ghost" disabled={page <= 1} onClick={() => url.set({ page: page - 1 > 1 ? String(page - 1) : null })} aria-label="Previous page">
                    <ChevronLeft />
                  </Button>
                  <Button size="icon-sm" variant="ghost" disabled={page >= pages} onClick={() => url.set({ page: String(page + 1) })} aria-label="Next page">
                    <ChevronRight />
                  </Button>
                </div>
              </div>
            ) : null}
          </Panel>
        </>
      )}
      <OrderSheet id={openId} onClose={() => url.set({ id: null })} />
    </Page>
  )
}

export default function OrdersPage() {
  return (
    <Suspense>
      <OrdersView />
    </Suspense>
  )
}
