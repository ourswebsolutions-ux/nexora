import { cn } from '@nexora/ui'

/** Two-column settings row: what it is on the left, the controls on the right. */
export function SettingsSection({ title, description, children, className }: { title: string; description?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn('grid gap-4 border-b border-line py-6 first:pt-0 last:border-0 md:grid-cols-[260px_1fr] md:gap-10', className)}>
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {description ? <p className="mt-1 text-[13px] text-fg-muted">{description}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

export function SaveBar({ dirty, saving, onSave, onDiscard }: { dirty: boolean; saving: boolean; onSave: () => void; onDiscard: () => void }) {
  if (!dirty && !saving) return null
  return (
    <div className="sticky bottom-4 z-20 mx-auto mt-2 flex w-fit items-center gap-3 rounded-xl border border-line bg-surface py-2 pl-4 pr-2 shadow-lg animate-pop-in" role="region" aria-label="Unsaved changes">
      <span className="text-[13px] text-fg-muted">You have unsaved changes</span>
      <button type="button" onClick={onDiscard} disabled={saving} className="h-8 rounded-lg px-3 text-[13px] font-medium text-fg-muted hover:bg-muted hover:text-fg disabled:opacity-50">
        Discard
      </button>
      <button type="button" onClick={onSave} disabled={saving} className="h-8 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-accent-fg shadow-sm hover:bg-accent-hover disabled:opacity-60">
        {saving ? 'Saving…' : 'Save'}
      </button>
    </div>
  )
}
