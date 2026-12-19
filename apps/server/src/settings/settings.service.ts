import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import { AutomationSettings, CostSettings, OWNER_EVENTS, OwnerNotificationSettings, SpendGuard, SupportSettings, WhatsAppRouting } from '@nexora/shared'
import type { Logger } from 'pino'
import type { z } from 'zod'
import { LOGGER, PrismaService } from '../core/providers'

const COSTS_UNSET: CostSettings = { shipping: null, codFee: null, paymentFee: null, other: null }
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Cautious until the owner decides otherwise: the AI prepares drafts and a person sends them. */
function supportDefaults(): SupportSettings {
  const channel = () => ({ mode: 'default' as const, instructions: '' })
  return {
    enabled: true,
    tone: 'friendly',
    creativity: 'balanced',
    replyLength: 'short',
    languages: ['en'],
    matchCustomerLanguage: true,
    instructions: '',
    introduce: true,
    defaultMode: 'suggest',
    hours: 'always',
    channels: { wa_baileys: channel(), wa_cloud: channel(), messenger: channel(), instagram: channel() },
    escalation: { keywords: ['refund', 'complaint', 'manager'], onComplaint: true, onRefundRequest: true, whenUnsure: true, message: 'Thanks for your message. A member of our team will get back to you shortly.' },
    limits: { perConversation: 20, perDay: 300, requestsPerDay: 1000, monthlyBudgetUsd: 20 },
    provider: { primary: null, fallback: false }
  }
}

/**
 * Per-business settings documents (BusinessSetting rows). Each key has a Zod schema from
 * @nexora/shared and a default; values are validated on every write and on every read, so a bad
 * row can't break a screen — it falls back to the default and is logged.
 */
export const SETTINGS = {
  'whatsapp.routing': {
    schema: WhatsAppRouting,
    defaults: (): WhatsAppRouting => ({ defaultProvider: null, fallbackEnabled: false })
  },
  'notifications.owner': {
    schema: OwnerNotificationSettings,
    defaults: (): OwnerNotificationSettings => ({
      whatsappEnabled: false,
      provider: 'default',
      recipientPhone: '',
      events: Object.fromEntries(OWNER_EVENTS.map((e) => [e.key, e.defaultOn])) as OwnerNotificationSettings['events'],
      quietHours: { enabled: true, from: '22:00', to: '08:00' },
      dailySummaryAt: '08:00'
    }),
    /** Events added in later versions get their default, so older saved settings stay valid. */
    upgrade: (raw: unknown): unknown => {
      if (!raw || typeof raw !== 'object' || !('events' in raw) || typeof raw.events !== 'object' || !raw.events) return raw
      const events = { ...Object.fromEntries(OWNER_EVENTS.map((e) => [e.key, e.defaultOn])), ...(raw.events as object) }
      return { ...raw, events }
    }
  },
  'ai.support': {
    schema: SupportSettings,
    defaults: supportDefaults,
    /** Fields added in later versions get their default, so earlier choices (tone, rules, provider) stay. */
    upgrade: (raw: unknown): unknown => {
      if (!isObject(raw)) return raw
      const d = supportDefaults()
      const channels = isObject(raw.channels) ? raw.channels : {}
      return {
        ...d,
        ...raw,
        channels: Object.fromEntries(Object.entries(d.channels).map(([k, v]) => [k, { ...v, ...(isObject(channels[k]) ? channels[k] : {}) }])),
        escalation: { ...d.escalation, ...(isObject(raw.escalation) ? raw.escalation : {}) },
        limits: { ...d.limits, ...(isObject(raw.limits) ? raw.limits : {}) },
        provider: { ...d.provider, ...(isObject(raw.provider) ? raw.provider : {}) }
      }
    }
  },
  /** Extra order costs the store doesn't report; null = not entered, so profit says so. */
  'analytics.costs': {
    schema: CostSettings,
    defaults: (): CostSettings => ({ ...COSTS_UNSET })
  },
  /** Conservative until the owner sets their own limits: every ad change needs approval. */
  'ads.spendGuard': {
    schema: SpendGuard,
    defaults: (): SpendGuard => ({ mode: 'approval', dailyCap: 0, monthlyCap: 0, maxBudgetIncreasePct: 20 })
  },
  /** Shared by all automations: when the business is open (business time zone). */
  'automations.settings': {
    schema: AutomationSettings,
    defaults: (): AutomationSettings => ({ businessHours: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' } })
  }
} as const

export type SettingKey = keyof typeof SETTINGS
export type SettingValue<K extends SettingKey> = z.output<(typeof SETTINGS)[K]['schema']>

@Injectable()
export class SettingsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(LOGGER) private readonly log: Logger
  ) {}

  async get<K extends SettingKey>(businessId: string, key: K, tx?: Prisma.TransactionClient): Promise<SettingValue<K>> {
    const def = SETTINGS[key]
    const row = await (tx ?? this.db).businessSetting.findUnique({ where: { businessId_key: { businessId, key } } })
    if (!row) return def.defaults() as SettingValue<K>
    const raw = 'upgrade' in def ? def.upgrade(row.value) : row.value
    const parsed = def.schema.safeParse(raw)
    if (parsed.success) return parsed.data as SettingValue<K>
    this.log.warn({ key, businessId }, 'stored setting is invalid; using defaults')
    return def.defaults() as SettingValue<K>
  }

  async set<K extends SettingKey>(businessId: string, key: K, value: SettingValue<K>, tx?: Prisma.TransactionClient): Promise<SettingValue<K>> {
    const clean = SETTINGS[key].schema.parse(value) as Prisma.InputJsonValue
    await (tx ?? this.db).businessSetting.upsert({
      where: { businessId_key: { businessId, key } },
      create: { businessId, key, value: clean },
      update: { value: clean }
    })
    return clean as SettingValue<K>
  }
}
