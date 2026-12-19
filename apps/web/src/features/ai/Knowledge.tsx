'use client'

import { useRef, useState } from 'react'
import { BookOpen, FileText, MoreHorizontal, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { KnowledgeInput, type KnowledgeItem, type KnowledgeKind } from '@nexora/shared'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, Field, Input, Menu, MenuContent, MenuItem, MenuTrigger, Panel, PanelHeader, Select, Skeleton, Switch, Textarea, cn } from '@nexora/ui'
import { ErrorState } from '@/components/common'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useForm } from '@/lib/form'
import { useFormat } from '@/lib/format'

const KIND: Record<KnowledgeKind, { label: string; example: string }> = {
  business: { label: 'About the business', example: 'e.g. Who we are' },
  product: { label: 'Product details', example: 'e.g. Care instructions for linen' },
  shipping: { label: 'Shipping', example: 'e.g. Delivery times and prices' },
  policy: { label: 'Returns and policies', example: 'e.g. Returns' },
  payment: { label: 'Payment', example: 'e.g. How to pay by bank transfer' },
  faq: { label: 'Questions & answers', example: 'e.g. Do you deliver on weekends?' },
  support: { label: 'How to handle support', example: 'e.g. Damaged items' },
  document: { label: 'Documents', example: 'e.g. Size guide' }
}
const KIND_ORDER = Object.keys(KIND) as KnowledgeKind[]

function KnowledgeDialog({ item, onClose }: { item: KnowledgeItem | null; onClose: () => void }) {
  const form = useForm(KnowledgeInput, item ? { kind: item.kind, title: item.title, content: item.content, enabled: item.enabled } : { kind: 'faq', title: '', content: '', enabled: true })
  const { values, set, errors } = form
  const inv = { invalidates: ['ai.knowledge' as const], onSuccess: onClose }
  const create = useApiMutation('ai.createKnowledge', { ...inv, success: 'Added' })
  const update = useApiMutation('ai.updateKnowledge', { ...inv, success: 'Saved' })
  const faq = values.kind === 'faq'
  return (
    <Dialog
      open
      onOpenChange={(v) => !v && onClose()}
      title={item ? 'Edit entry' : 'Add to knowledge'}
      description="The AI answers only from what you write here and from your live store data."
      size="lg"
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
              if (item) update.mutate({ ...d, id: item.id })
              else create.mutate(d)
            }}
          >
            {item ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Type" htmlFor="kn-kind" hint={values.kind === 'support' ? 'Instructions for AI. It follows them and is told not to quote them to customers.' : undefined}>
          <Select id="kn-kind" value={values.kind} onChange={(e) => set('kind', e.target.value as KnowledgeKind)}>
            {KIND_ORDER.filter((k) => k !== 'document' || item?.source === 'document').map((k) => (
              <option key={k} value={k}>
                {KIND[k].label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={faq ? 'Question' : 'Title'} htmlFor="kn-title" error={errors.title}>
          <Input id="kn-title" value={values.title} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} placeholder={KIND[values.kind].example} />
        </Field>
        <Field label={faq ? 'Answer' : 'Details'} htmlFor="kn-content" error={errors.content}>
          <Textarea id="kn-content" rows={item?.source === 'document' ? 14 : 6} value={values.content} onChange={(e) => set('content', e.target.value)} aria-invalid={!!errors.content} />
        </Field>
      </div>
    </Dialog>
  )
}

export function Knowledge() {
  const fmt = useFormat()
  const q = useApi('ai.knowledge', {})
  const [editing, setEditing] = useState<KnowledgeItem | 'new' | null>(null)
  const [deleting, setDeleting] = useState<KnowledgeItem | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const upload = useApiMutation('ai.importDocument', { invalidates: ['ai.knowledge'], success: (o) => `“${o.title}” was read and the AI uses it from now on. Please check its text.`, onSuccess: (o) => setEditing(o) })
  const toggle = useApiMutation('ai.updateKnowledge', { invalidates: ['ai.knowledge'] })
  const del = useApiMutation('ai.deleteKnowledge', { invalidates: ['ai.knowledge'], success: 'Removed', onSuccess: () => setDeleting(null) })
  const buttons = (
    <div className="flex shrink-0 gap-2">
      <Button size="sm" loading={upload.isPending} onClick={() => file.current?.click()}>
        {!upload.isPending ? <Upload /> : null}
        Upload
      </Button>
      <Button size="sm" variant="primary" onClick={() => setEditing('new')}>
        <Plus />
        Add
      </Button>
    </div>
  )

  return (
    <Panel>
      <PanelHeader title="Knowledge" description="Prices and stock come from your store. Add everything else here." actions={buttons} />
      <input
        ref={file}
        type="file"
        accept=".pdf,.docx,.txt,.md,.csv"
        className="sr-only"
        tabIndex={-1}
        aria-label="Upload a document"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) upload.mutate({ file: f })
        }}
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : q.data.length === 0 ? (
        <EmptyState compact icon={<BookOpen />} title="Nothing here yet" description="Start with your delivery times, return policy and the questions customers ask most." />
      ) : (
        <div className="border-t border-line">
          {KIND_ORDER.filter((k) => q.data.some((i) => i.kind === k)).map((k) => (
            <section key={k} aria-label={KIND[k].label}>
              <h3 className="bg-subtle px-4 py-1.5 text-2xs font-medium uppercase tracking-wider text-fg-subtle">{KIND[k].label}</h3>
              <ul className="divide-y divide-line">
                {q.data
                  .filter((i) => i.kind === k)
                  .map((i) => (
                    <li key={i.id} className="flex items-start gap-3 px-4 py-3">
                      <div className={cn('min-w-0 flex-1', !i.enabled && 'opacity-60')}>
                        <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-fg">
                          {i.title}
                          {i.fileName ? (
                            <Badge className="max-w-52 font-normal">
                              <FileText className="size-3 shrink-0" aria-hidden />
                              <span className="truncate">{i.fileName}</span>
                            </Badge>
                          ) : null}
                          {!i.enabled ? <Badge>Not used</Badge> : null}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{i.content.slice(0, 400)}</p>
                        <p className="mt-1 text-2xs text-fg-subtle">Changed {fmt.date(i.updatedAt)}</p>
                      </div>
                      <Switch size="sm" checked={i.enabled} disabled={toggle.isPending} onCheckedChange={(enabled) => toggle.mutate({ id: i.id, kind: i.kind, title: i.title, content: i.content, enabled })} label={`AI may use “${i.title}”`} />
                      <Menu>
                        <MenuTrigger asChild>
                          <Button size="icon-sm" variant="ghost" aria-label={`Options for ${i.title}`}>
                            <MoreHorizontal />
                          </Button>
                        </MenuTrigger>
                        <MenuContent>
                          <MenuItem icon={<Pencil />} onSelect={() => setEditing(i)}>
                            Edit
                          </MenuItem>
                          <MenuItem icon={<Trash2 />} danger onSelect={() => setDeleting(i)}>
                            Remove
                          </MenuItem>
                        </MenuContent>
                      </Menu>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {editing ? <KnowledgeDialog key={editing === 'new' ? 'new' : editing.id} item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title="Remove this entry?"
        description={deleting ? `The AI will no longer use “${deleting.title}”. To keep it for later, switch it off instead.` : undefined}
        confirmLabel="Remove"
        tone="danger"
        loading={del.isPending}
        onConfirm={() => deleting && del.mutate({ id: deleting.id })}
      />
    </Panel>
  )
}
