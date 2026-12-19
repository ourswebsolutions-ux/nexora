import { z } from 'zod'
import { Id, Timestamp } from './common'

/** What starts a workflow. Every trigger is a real event NEXORA observes (see catalog/workflows). */
export const TriggerType = z.enum([
  'order.created',
  'order.paid',
  'order.cancelled',
  'order.shipped',
  'order.delivered',
  'stock.low',
  'message.received',
  'campaign.results',
  'integration.problem',
  'schedule.daily',
  'schedule.weekly'
])
export type TriggerType = z.infer<typeof TriggerType>

/** What a workflow step does. */
export const ActionType = z.enum(['notify_owner', 'message_customer', 'reply', 'flag_order', 'suggest_pause'])
export type ActionType = z.infer<typeof ActionType>

export const ConditionOp = z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains', 'is_true', 'is_false'])
export type ConditionOp = z.infer<typeof ConditionOp>

export const WorkflowCondition = z.object({
  field: z.string().min(1).max(48),
  op: ConditionOp,
  value: z.union([z.string().max(200), z.number(), z.boolean(), z.null()]).default(null)
})
export type WorkflowCondition = z.infer<typeof WorkflowCondition>

const HourMinute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')

export const WorkflowStep = z.object({
  action: ActionType,
  /** Minutes to wait after the previous step (or the trigger), up to 30 days. */
  waitMinutes: z.number().int().min(0).max(43_200).default(0),
  /** WhatsApp connection for customer messages: the automation default or a specific one. */
  provider: z.enum(['default', 'wa_baileys', 'wa_cloud']).default('default'),
  /** Message text with {{variables}}; required for messages and notifications. */
  message: z.string().max(1000).default(''),
  /** Before a delayed step runs, check the conditions again and skip it if they no longer hold. */
  recheck: z.boolean().default(true)
})
export type WorkflowStep = z.infer<typeof WorkflowStep>

export const WorkflowSchedule = z.object({
  /** For schedule triggers: local time of day (business timezone). */
  at: HourMinute.default('09:00'),
  /** For weekly schedules: 0 = Sunday … 6 = Saturday. */
  weekday: z.number().int().min(0).max(6).default(1),
  /** Hold steps that fall outside business hours until the next opening. */
  businessHoursOnly: z.boolean().default(false)
})
export type WorkflowSchedule = z.infer<typeof WorkflowSchedule>

export const WorkflowInput = z.object({
  name: z.string().trim().min(2, 'Name the workflow').max(120),
  templateKey: z.string().max(64).nullable().default(null),
  trigger: TriggerType,
  conditions: z.array(WorkflowCondition).max(8).default([]),
  steps: z.array(WorkflowStep).min(1, 'Add at least one step').max(5, 'Up to 5 steps'),
  schedule: WorkflowSchedule.default({ at: '09:00', weekday: 1, businessHoursOnly: false })
})
export type WorkflowInput = z.infer<typeof WorkflowInput>

export const Workflow = WorkflowInput.extend({
  id: Id,
  enabled: z.boolean(),
  paused: z.boolean(),
  lastRunAt: Timestamp.nullable(),
  lastStatus: z.enum(['ok', 'failed']).nullable(),
  /** Runs in the last 7 days. */
  runs7d: z.number().int(),
  /** Integrations still needed before it can act, e.g. "WhatsApp". */
  needs: z.array(z.string()).default([]),
  createdAt: Timestamp
})
export type Workflow = z.infer<typeof Workflow>

export const UpdateWorkflowInput = WorkflowInput.extend({ id: Id })
export const WorkflowIdInput = z.object({ id: Id })
export const SetWorkflowEnabledInput = z.object({ id: Id, enabled: z.boolean() })
export const SetWorkflowPausedInput = z.object({ id: Id, paused: z.boolean() })

/** "Test": what would happen with recent real data. Nothing is sent. */
export const AutomationTestResult = z.object({
  /** Whether the real data used would start it. */
  wouldRun: z.boolean(),
  /** The real record used, e.g. "Order #1042", or null when there is none yet. */
  sample: z.string().nullable(),
  summary: z.string(),
  steps: z.array(z.object({ text: z.string(), ok: z.boolean() }))
})
export type AutomationTestResult = z.infer<typeof AutomationTestResult>
