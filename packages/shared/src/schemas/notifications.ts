import { z } from 'zod'
import { Timestamp } from './common'
import { WhatsAppProvider } from './integrations'

export const OwnerEvent = z.enum([
  'new_order',
  'payment_received',
  'order_cancelled',
  'order_confirmed',
  'suspicious_order',
  'confirmation_failed',
  'new_inquiry',
  'spend_alert',
  'poor_campaign',
  'low_inventory',
  'daily_summary',
  'automation_error',
  'integration_problem',
  'workflow_alert'
])
export type OwnerEvent = z.infer<typeof OwnerEvent>

const HourMinute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')

export const OwnerNotificationSettings = z.object({
  /** WhatsApp messages to the owner. In-app notifications are always on. */
  whatsappEnabled: z.boolean(),
  provider: z.union([WhatsAppProvider, z.literal('default')]),
  recipientPhone: z.string().regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a phone number with country code').or(z.literal('')),
  events: z.record(OwnerEvent, z.boolean()),
  quietHours: z.object({ enabled: z.boolean(), from: HourMinute, to: HourMinute }),
  dailySummaryAt: HourMinute
})
export type OwnerNotificationSettings = z.infer<typeof OwnerNotificationSettings>

export const AppNotification = z.object({
  id: z.string(),
  at: Timestamp,
  event: OwnerEvent,
  title: z.string(),
  body: z.string(),
  read: z.boolean(),
  href: z.string().nullable()
})
export type AppNotification = z.infer<typeof AppNotification>

export const Preferences = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  accent: z.enum(['indigo', 'blue', 'violet', 'emerald', 'amber', 'rose', 'graphite']),
  sidebar: z.enum(['expanded', 'collapsed']),
  density: z.enum(['comfortable', 'compact']),
  dashboardRange: z.enum(['7d', '30d', '90d'])
})
export type Preferences = z.infer<typeof Preferences>
export type Accent = Preferences['accent']
