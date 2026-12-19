'use client'

import * as React from 'react'
import { Dialog as RDialog, DropdownMenu as RMenu, Popover as RPopover, Tooltip as RTooltip } from 'radix-ui'
import { X } from 'lucide-react'
import { cn } from './cn'
import { Button } from './controls'

/* ----------------------------------------------------------------- Dialog */

/**
 * Sends focus back to what had it when the overlay opened (a table row, a menu's button), so a
 * keyboard user carries on from the same place. Without such an element, the default applies.
 */
function useFocusReturn() {
  const from = React.useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus: () => {
      from.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    },
    onCloseAutoFocus: (e: Event) => {
      const el = from.current
      from.current = null
      if (el?.isConnected) {
        e.preventDefault()
        el.focus()
      }
    }
  }
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md'
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
  footer?: React.ReactNode
  size?: 'sm' | 'md' | 'lg'
}) {
  const focusReturn = useFocusReturn()
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in" />
        <RDialog.Content
          {...focusReturn}
          className={cn(
            'fixed left-1/2 top-[12vh] z-50 flex max-h-[80vh] w-[calc(100vw-2rem)] -translate-x-1/2 flex-col rounded-xl border border-line bg-surface shadow-lg data-[state=open]:animate-pop-in focus:outline-none',
            size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-lg'
          )}
        >
          <div className="flex items-start justify-between gap-4 px-5 pb-3 pt-4.5">
            <div className="min-w-0">
              <RDialog.Title className="text-[15px] font-semibold text-fg">{title}</RDialog.Title>
              {description ? <RDialog.Description className="mt-1 text-[13px] text-fg-muted">{description}</RDialog.Description> : <RDialog.Description className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</RDialog.Description>}
            </div>
            <RDialog.Close asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Close" className="-mr-1.5 -mt-0.5">
                <X />
              </Button>
            </RDialog.Close>
          </div>
          {children ? <div className="min-h-0 overflow-y-auto px-5 pb-5">{children}</div> : null}
          {footer ? <div className="flex items-center justify-end gap-2 border-t border-line bg-subtle px-5 py-3 rounded-b-xl">{footer}</div> : null}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  )
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  tone = 'primary',
  loading,
  onConfirm,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: React.ReactNode
  confirmLabel: string
  tone?: 'primary' | 'danger'
  loading?: boolean
  onConfirm: () => void
  children?: React.ReactNode
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={loading}>
            Cancel
          </Button>
          <Button variant={tone} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  )
}

/* ------------------------------------------------------------------ Sheet */

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  actions,
  children,
  footer,
  width = 'md'
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  width?: 'md' | 'lg'
}) {
  const focusReturn = useFocusReturn()
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in" />
        <RDialog.Content
          {...focusReturn}
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-line bg-surface shadow-lg data-[state=open]:animate-slide-in focus:outline-none',
            width === 'lg' ? 'sm:max-w-2xl' : 'sm:max-w-lg'
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0">
              <RDialog.Title className="truncate text-[15px] font-semibold text-fg">{title}</RDialog.Title>
              {description ? <RDialog.Description className="mt-0.5 text-[13px] text-fg-muted">{description}</RDialog.Description> : <RDialog.Description className="sr-only">Details</RDialog.Description>}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {actions}
              <RDialog.Close asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Close">
                  <X />
                </Button>
              </RDialog.Close>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          {footer ? <div className="flex items-center justify-end gap-2 border-t border-line bg-subtle px-5 py-3">{footer}</div> : null}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  )
}

/* ------------------------------------------------------------------- Menu */

/**
 * Not modal by default: a modal menu marks the rest of the page hidden from screen readers while
 * it still holds focusable controls. Escape, a click outside or Tab still close it.
 */
export function Menu(props: React.ComponentProps<typeof RMenu.Root>) {
  return <RMenu.Root modal={false} {...props} />
}
export const MenuTrigger = RMenu.Trigger

export function MenuContent({ children, align = 'end', className }: { children: React.ReactNode; align?: 'start' | 'end' | 'center'; className?: string }) {
  return (
    <RMenu.Portal>
      <RMenu.Content
        align={align}
        sideOffset={6}
        className={cn('z-50 min-w-44 rounded-lg border border-line bg-surface p-1 shadow-md data-[state=open]:animate-pop-in', className)}
      >
        {children}
      </RMenu.Content>
    </RMenu.Portal>
  )
}

export function MenuItem({
  children,
  onSelect,
  danger,
  icon,
  disabled
}: {
  children: React.ReactNode
  onSelect: () => void
  danger?: boolean
  icon?: React.ReactNode
  disabled?: boolean
}) {
  return (
    <RMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      className={cn(
        'flex h-8 cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[disabled]:opacity-50 [&_svg]:size-4',
        danger ? 'text-danger data-[highlighted]:bg-danger-soft' : 'text-fg data-[highlighted]:bg-muted'
      )}
    >
      {icon ? <span className={danger ? 'text-danger' : 'text-fg-subtle'}>{icon}</span> : null}
      {children}
    </RMenu.Item>
  )
}

export function MenuSeparator() {
  return <RMenu.Separator className="my-1 h-px bg-line" />
}

export function MenuLabel({ children }: { children: React.ReactNode }) {
  return <RMenu.Label className="px-2 pb-1 pt-1.5 text-2xs font-medium uppercase tracking-wide text-fg-subtle">{children}</RMenu.Label>
}

/* ---------------------------------------------------------------- Tooltip */

export const TooltipProvider = RTooltip.Provider

export function Tooltip({ content, children, side = 'top' }: { content: React.ReactNode; children: React.ReactNode; side?: 'top' | 'right' | 'bottom' | 'left' }) {
  if (!content) return <>{children}</>
  return (
    <RTooltip.Root delayDuration={350}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          sideOffset={6}
          className="z-[60] max-w-64 rounded-md bg-fg px-2 py-1 text-xs text-canvas shadow-md data-[state=delayed-open]:animate-fade-in"
        >
          {content}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  )
}

/* ---------------------------------------------------------------- Popover */

export const Popover = RPopover.Root
export const PopoverTrigger = RPopover.Trigger
export const PopoverClose = RPopover.Close

export function PopoverContent({ children, align = 'end', side = 'bottom', className }: { children: React.ReactNode; align?: 'start' | 'end' | 'center'; side?: 'top' | 'right' | 'bottom' | 'left'; className?: string }) {
  return (
    <RPopover.Portal>
      <RPopover.Content
        align={align}
        side={side}
        sideOffset={6}
        collisionPadding={12}
        className={cn('z-50 rounded-xl border border-line bg-surface shadow-md data-[state=open]:animate-pop-in focus:outline-none', className)}
      >
        {children}
      </RPopover.Content>
    </RPopover.Portal>
  )
}
