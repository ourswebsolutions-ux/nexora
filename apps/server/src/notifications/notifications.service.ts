import { Inject, Injectable } from '@nestjs/common'
import { isUniqueViolation } from '@nexora/db'
import type { OwnerEvent, TestResult } from '@nexora/shared'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { MessagingService } from '../messaging/messaging.service'
import { SettingsService } from '../settings/settings.service'
import { localParts, safeZone } from '../automations/time'

export interface OwnerAlert {
  businessId: string
  event: OwnerEvent
  title: string
  body: string
  href?: string | null
  /** The same key never notifies twice (e.g. "low:<variant>:<day>"). */
  dedupeKey?: string
  /** Notify even if the owner switched this event off, because they asked for it directly (a workflow, a report). */
  force?: boolean
}

export type AlertOutcome =
  | { shown: false; reason: 'event_off' | 'duplicate'; message: string }
  | { shown: true; whatsapp: 'sent' | 'off' | 'quiet' | 'not_sent'; message: string; retryable?: boolean }

function quiet(q: { enabled: boolean; from: string; to: string }, time: string): boolean {
  if (!q.enabled || q.from === q.to) return false
  return q.from < q.to ? time >= q.from && time < q.to : time >= q.from || time < q.to
}

/**
 * Tells the owner about something: always in NEXORA (the bell), and on WhatsApp when they switched
 * WhatsApp alerts on — never during their quiet hours. Each kind of event can be switched off in
 * Settings → Notifications.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(MessagingService) private readonly messaging: MessagingService,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  async wants(businessId: string, event: OwnerEvent): Promise<boolean> {
    return (await this.settings.get(businessId, 'notifications.owner')).events[event] ?? false
  }

  async notify(a: OwnerAlert): Promise<AlertOutcome> {
    const s = await this.settings.get(a.businessId, 'notifications.owner')
    if (!a.force && !s.events[a.event]) return { shown: false, reason: 'event_off', message: 'You switched this notification off.' }
    let logId: string | null
    try {
      // Together: a crash can't leave "already told" behind without the notification itself.
      logId = await this.db.$transaction(async (tx) => {
        const entry = a.dedupeKey ? await tx.ownerNotificationLog.create({ data: { businessId: a.businessId, dedupKey: a.dedupeKey.slice(0, 191), event: a.event, status: 'pending' } }) : null
        await tx.notification.create({ data: { businessId: a.businessId, event: a.event, title: a.title.slice(0, 191), body: a.body.slice(0, 1000), href: a.href ?? null } })
        await this.events.publish(a.businessId, 'notification.created', ['notifications.feed'], tx)
        return entry?.id ?? null
      })
    } catch (e) {
      if (isUniqueViolation(e)) return { shown: false, reason: 'duplicate', message: 'You were already told about this.' }
      throw e
    }
    this.events.wake()

    let outcome: AlertOutcome
    if (!s.whatsappEnabled || !s.recipientPhone) {
      outcome = { shown: true, whatsapp: 'off', message: 'Shown in NEXORA.' }
    } else {
      const b = await this.db.business.findUniqueOrThrow({ where: { id: a.businessId }, select: { timezone: true } })
      if (quiet(s.quietHours, localParts(safeZone(b.timezone)).time)) {
        outcome = { shown: true, whatsapp: 'quiet', message: 'Shown in NEXORA; no WhatsApp during your quiet hours.' }
      } else {
        const r = await this.messaging.sendToOwner(a.businessId, s.recipientPhone, `${a.title}\n${a.body}`, s.provider)
        outcome =
          r.status === 'sent'
            ? { shown: true, whatsapp: 'sent', message: 'Shown in NEXORA and sent to your WhatsApp.' }
            : { shown: true, whatsapp: 'not_sent', message: `Shown in NEXORA. WhatsApp alert not sent: ${r.reason}`, retryable: r.status === 'failed' && r.retryable }
      }
    }
    if (logId) await this.db.ownerNotificationLog.update({ where: { id: logId }, data: { status: outcome.shown ? outcome.whatsapp : 'skipped' } })
    return outcome
  }

  /** Settings → Notifications → "Send a test". Reports exactly what happened. */
  async sendTest(businessId: string): Promise<TestResult> {
    const s = await this.settings.get(businessId, 'notifications.owner')
    await this.db.notification.create({ data: { businessId, event: 'workflow_alert', title: 'Test notification', body: 'Notifications from NEXORA appear here.', href: null } })
    await this.events.publish(businessId, 'notification.created', ['notifications.feed'])
    if (!s.whatsappEnabled || !s.recipientPhone) return { ok: true, message: 'A test notification is now in NEXORA (the bell). WhatsApp alerts are off, so nothing was sent to your phone.' }
    const r = await this.messaging.sendToOwner(businessId, s.recipientPhone, 'NEXORA test alert: WhatsApp alerts are working.', s.provider)
    if (r.status === 'sent') return { ok: true, message: 'A test alert was sent to your WhatsApp and shown in NEXORA.' }
    return { ok: false, message: `A test notification is in NEXORA, but the WhatsApp alert wasn’t sent: ${r.reason}` }
  }
}
