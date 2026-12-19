'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2, MoreHorizontal, Plus, RefreshCw, Smartphone, Trash2 } from 'lucide-react'
import { integrationDef, type BaileysAccount } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Field, Input, Menu, MenuContent, MenuItem, MenuTrigger, Sheet, Skeleton, type Tone } from '@nexora/ui'
import { Notice } from '@/components/common'
import { isAvailable } from '@/lib/api/client'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useFormat } from '@/lib/format'

const STATUS: Record<BaileysAccount['status'], { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'success' },
  pairing: { label: 'Waiting for scan', tone: 'info' },
  disconnected: { label: 'Reconnecting', tone: 'warning' },
  logged_out: { label: 'Logged out', tone: 'danger' },
  error: { label: 'Problem', tone: 'danger' }
}
const INV = ['whatsapp.accounts', 'integrations.list', 'whatsapp.routing', 'dashboard.summary'] as const

function Pairing({ accountId, onDone }: { accountId: string; onDone: () => void }) {
  const q = useApi('whatsapp.pairing', { id: accountId }, { refetchInterval: (query) => (query.state.data?.status === 'connected' || query.state.data?.status === 'expired' ? false : 1500), placeholderData: undefined })
  const reconnect = useApiMutation('whatsapp.reconnect', { invalidates: [...INV] })
  const s = q.data
  const done = s?.status === 'connected'
  const notified = useRef(false)

  useEffect(() => {
    if (done && !notified.current) {
      notified.current = true
      onDone()
    }
  }, [done, onDone])

  return (
    <div className="flex flex-col items-center gap-4 rounded-lg border border-line bg-subtle px-4 py-6 text-center">
      {!s || s.status === 'waiting' ? (
        <>
          <Loader2 className="size-6 animate-spin text-fg-subtle" />
          <p className="text-[13px] text-fg-muted">Preparing a code…</p>
        </>
      ) : s.status === 'qr' && s.qr ? (
        <>
          <img src={s.qr} alt="QR code to link WhatsApp" className="size-52 rounded-lg bg-white p-2 shadow-sm" />
          <ol className="space-y-1 text-left text-[13px] text-fg-muted">
            <li>1. Open WhatsApp on your phone</li>
            <li>2. Go to Settings → Linked devices → Link a device</li>
            <li>3. Point your phone at this code</li>
          </ol>
          {s.message ? <p className="text-xs text-warning">{s.message}</p> : null}
        </>
      ) : done ? (
        <>
          <CheckCircle2 className="size-8 text-success" />
          <p className="text-[13px] font-medium">WhatsApp is linked</p>
        </>
      ) : (
        <>
          <p className="text-[13px] text-fg-muted">{s.message ?? 'The code expired.'}</p>
          <Button size="sm" onClick={() => reconnect.mutate({ id: accountId }, { onSuccess: () => q.refetch() })} loading={reconnect.isPending}>
            Show a new code
          </Button>
        </>
      )}
    </div>
  )
}

export function BaileysSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const fmt = useFormat()
  const def = integrationDef('wa_baileys')
  const live = isAvailable('whatsapp.accounts')
  const accounts = useApi('whatsapp.accounts', {}, { enabled: open && live, refetchInterval: open && live ? 10_000 : false })
  const [label, setLabel] = useState('')
  const [adding, setAdding] = useState(false)
  const [pairingId, setPairingId] = useState<string | null>(null)
  const [removing, setRemoving] = useState<BaileysAccount | null>(null)
  const add = useApiMutation('whatsapp.addAccount', { invalidates: [...INV], onSuccess: (p) => (setPairingId(p.accountId), setAdding(false), setLabel('')) })
  const reconnect = useApiMutation('whatsapp.reconnect', { invalidates: [...INV], onSuccess: (p) => setPairingId(p.accountId) })
  const remove = useApiMutation('whatsapp.removeAccount', { invalidates: [...INV], success: 'Number removed', onSuccess: () => setRemoving(null) })

  return (
    <Sheet open={open} onOpenChange={(v) => !v && (setPairingId(null), onClose())} title={def.name} description={def.summary}>
      <div className="flex flex-col gap-5 p-5">
        <Notice tone="info">{def.notice}</Notice>
        {!live ? (
          <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[13px] leading-relaxed text-fg-muted">
            This version of the NEXORA server can’t link a phone. You can use the official WhatsApp Business Platform instead.
          </p>
        ) : (
          <>

          {pairingId ? (
            <div className="flex flex-col gap-3">
              <Pairing
                accountId={pairingId}
                onDone={() => {
                  void accounts.refetch()
                }}
              />
              <Button variant="ghost" size="sm" className="self-center" onClick={() => setPairingId(null)}>
                Done
              </Button>
            </div>
          ) : null}

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-medium uppercase tracking-wider text-fg-subtle">Linked numbers</h3>
              {!adding && !pairingId ? (
                <Button size="sm" onClick={() => setAdding(true)}>
                  <Plus />
                  Link a number
                </Button>
              ) : null}
            </div>
            {adding ? (
              <form
                className="mb-3 flex items-end gap-2 rounded-lg border border-line p-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  add.mutate({ label: label || 'Store number' })
                }}
              >
                <Field label="Name for this number" htmlFor="wa-label" className="flex-1" hint="Only you see it.">
                  <Input id="wa-label" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Store number" />
                </Field>
                <Button variant="ghost" onClick={() => setAdding(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={add.isPending}>
                  Show code
                </Button>
              </form>
            ) : null}
            {!accounts.data ? (
              <Skeleton className="h-16" />
            ) : accounts.data.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-[13px] text-fg-muted">No numbers linked yet.</p>
            ) : (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {accounts.data.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-3.5 py-3">
                    <Smartphone className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 text-[13px] font-medium">
                        {a.label}
                        <Badge tone={STATUS[a.status].tone} dot>
                          {STATUS[a.status].label}
                        </Badge>
                      </p>
                      <p className="text-xs text-fg-muted">
                        {a.phone ?? 'Not linked yet'}
                        {a.status === 'connected' ? ` · ${a.sentToday} of ${a.dailyLimit} messages today` : ''}
                        {a.lastActivityAt ? ` · active ${fmt.relative(a.lastActivityAt)}` : ''}
                      </p>
                    </div>
                    <Menu>
                      <MenuTrigger asChild>
                        <Button size="icon-sm" variant="ghost" aria-label={`Options for ${a.label}`}>
                          <MoreHorizontal />
                        </Button>
                      </MenuTrigger>
                      <MenuContent>
                        {a.status !== 'connected' ? (
                          <MenuItem icon={<RefreshCw />} onSelect={() => reconnect.mutate({ id: a.id })}>
                            Link again
                          </MenuItem>
                        ) : null}
                        <MenuItem icon={<Trash2 />} danger onSelect={() => setRemoving(a)}>
                          Remove
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-fg-subtle">The link is stored encrypted on your server and reconnects by itself after restarts.</p>
          </section>
          </>
        )}
      </div>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(v) => !v && setRemoving(null)}
        title={`Remove ${removing?.label ?? 'this number'}?`}
        description="NEXORA unlinks from this WhatsApp number. Conversations and history stay."
        confirmLabel="Remove"
        tone="danger"
        loading={remove.isPending}
        onConfirm={() => removing && remove.mutate({ id: removing.id })}
      />
    </Sheet>
  )
}
