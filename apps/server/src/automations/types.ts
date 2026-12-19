import type { OwnerEvent, OwnerNotificationSettings, SpendGuard, TriggerType, WorkflowCondition } from '@nexora/shared'
import type { Facts } from './conditions'
import type { OrderReply } from './order-replies'
import type { BusinessHours } from './time'

/** Events the engine reacts to: the workflow triggers plus internal ones (not offered in the builder). */
export type EngineEventType = TriggerType | 'ads.synced'

export interface EngineEvent {
  id: string
  businessId: string
  type: EngineEventType
  /** The order, variant, campaign or schedule key it is about. */
  subjectId: string | null
  dedupeKey: string
  payload: Record<string, unknown>
  depth: number
  occurredAt: Date
}

/** Something that can happen to an automation step. */
export type StepAction =
  // Also available in the workflow builder
  | 'notify_owner'
  | 'message_customer'
  | 'reply'
  | 'flag_order'
  | 'suggest_pause'
  // Built-in automations only
  | 'confirm_order'
  | 'mark_no_response'
  | 'risk_check'
  | 'pause_campaign'
  | 'budget_change'
  | 'report'
  | 'ai_reply'
  | 'order_reply'

export interface StepParams {
  /** Message or notification text with {{variables}}, rendered just before the step runs. */
  template?: string
  title?: string
  event?: OwnerEvent
  href?: string
  /** Notify even if the owner switched this event off (the owner asked for it explicitly). */
  force?: boolean
  /** Stops the same owner alert twice. */
  dedupeKey?: string
  provider?: 'default' | 'wa_baileys' | 'wa_cloud'
  /** For customer messages: one message per intent, ever (stops two automations sending the same thing). */
  intent?: string
  /** confirm_order: which message. */
  kind?: 'confirm' | 'cod' | 'reminder' | 'shipped' | 'delivered' | 'daily' | 'weekly' | 'monthly' | 'ads'
  /** Reminder number (1, 2, 3). */
  n?: number
  /** Workflow steps: check the workflow's conditions again before running. */
  recheck?: boolean
  /** Only run while the order is in this confirmation state. */
  guard?: 'pending' | 'awaiting_reply'
  /** order_reply: what the customer answered, and what may happen then. */
  reply?: OrderReply
  onCancel?: 'notify' | 'cancel'
  addressOn?: boolean
  campaignId?: string
  /** budget_change: the new daily budget. */
  to?: number
  reason?: string
  /** Ad changes: only suggest, even when spending limits allow automatic changes. */
  suggestOnly?: boolean
}

export interface PlannedStep {
  action: StepAction
  /** Minutes after the previous step (or the event). */
  waitMinutes: number
  params: StepParams
}

/**
 * What one automation will do about one event. `runKey` makes it happen at most once (e.g. once
 * per order, or once per campaign per day); a skip records why nothing was done.
 */
export type PlannedRun = { runKey: string; summary: string; steps: PlannedStep[]; skip?: undefined } | { runKey: string; summary: string; skip: string; steps?: undefined }

export interface PlanContext {
  event: EngineEvent
  facts: Facts
  config: Record<string, string | number | boolean>
  owner: OwnerNotificationSettings
  guard: SpendGuard
  hours: BusinessHours
  /** Whether another built-in automation is on (e.g. COD checks take over confirmations). */
  isOn(key: string): boolean
}

export interface CatalogHandler {
  /** Events it reacts to. Empty: a setting other features read (e.g. "publish without asking"). */
  on: EngineEventType[]
  /** Schedule-based automations: when, in the business time zone. */
  schedule?: (c: { owner: OwnerNotificationSettings }) => { at: string; weekday?: number }
  plan(c: PlanContext): PlannedRun[]
}

export interface WorkflowDefinition {
  conditions: WorkflowCondition[]
  steps: { action: StepAction; waitMinutes: number; provider: 'default' | 'wa_baileys' | 'wa_cloud'; message: string; recheck: boolean }[]
  schedule: { at: string; weekday: number; businessHoursOnly: boolean }
}

/** The outcome of one step. Failures say whether trying again is safe. */
export type StepOutcome =
  | { status: 'succeeded' | 'skipped' | 'waiting_approval'; summary: string; output?: Record<string, unknown> }
  | { status: 'failed'; summary: string; retryable: boolean; inDoubt: boolean }

export class StepFailure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly inDoubt = false
  ) {
    super(message)
  }
}
