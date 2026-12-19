import type { ConfirmationStatus, FulfillmentStatus, OrderFlag, RiskLevel } from '@nexora/shared'
import { Badge, type Tone } from '@nexora/ui'

export const CONFIRMATION: Record<ConfirmationStatus, { label: string; tone: Tone }> = {
  pending: { label: 'New', tone: 'info' },
  awaiting_reply: { label: 'Awaiting reply', tone: 'warning' },
  confirmed: { label: 'Confirmed', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  no_response: { label: 'No response', tone: 'danger' }
}

export const FULFILLMENT: Record<FulfillmentStatus, { label: string; tone: Tone }> = {
  unfulfilled: { label: 'Not shipped', tone: 'neutral' },
  fulfilled: { label: 'Label created', tone: 'info' },
  in_transit: { label: 'In transit', tone: 'info' },
  delivered: { label: 'Delivered', tone: 'success' },
  returned: { label: 'Returned', tone: 'warning' }
}

export const FLAG_LABEL: Record<OrderFlag, string> = {
  duplicate: 'Possible duplicate',
  suspicious: 'Unusual order',
  address_changed: 'Address changed',
  first_order: 'First order'
}

export const RISK: Record<RiskLevel, { label: string; tone: Tone }> = {
  low: { label: 'Low risk', tone: 'neutral' },
  medium: { label: 'Medium risk', tone: 'warning' },
  high: { label: 'High risk', tone: 'danger' }
}

export function ConfirmationBadge({ status }: { status: ConfirmationStatus }) {
  const s = CONFIRMATION[status]
  return (
    <Badge tone={s.tone} dot>
      {s.label}
    </Badge>
  )
}

export function FulfillmentBadge({ status }: { status: FulfillmentStatus }) {
  const s = FULFILLMENT[status]
  return <Badge tone={s.tone === 'neutral' ? 'neutral' : s.tone}>{s.label}</Badge>
}
