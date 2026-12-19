import { z } from 'zod'
import { PageInput, Timestamp } from './common'

export const AutomationState = z.object({
  key: z.string(),
  enabled: z.boolean(),
  /** Values for the catalog's config fields; missing keys use the field default. */
  config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  lastRunAt: Timestamp.nullable(),
  lastStatus: z.enum(['ok', 'failed']).nullable(),
  /** Paused: nothing new starts and planned steps wait until it is resumed. */
  paused: z.boolean().default(false),
  /** Planned steps waiting for their time (e.g. reminders). */
  scheduled: z.number().int().default(0)
})
export type AutomationState = z.infer<typeof AutomationState>

export const SetAutomationInput = z.object({ key: z.string(), enabled: z.boolean() })
export const AutomationConfigInput = z.object({
  key: z.string(),
  config: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
})

export const RunStatus = z.enum(['scheduled', 'running', 'succeeded', 'failed', 'skipped', 'waiting_approval', 'cancelled'])
export type RunStatus = z.infer<typeof RunStatus>

export const AutomationRun = z.object({
  id: z.string(),
  key: z.string(),
  at: Timestamp,
  status: RunStatus,
  summary: z.string(),
  detail: z.string().nullable(),
  /** The automation or workflow name. */
  title: z.string().default(''),
  /** A failed step that certainly didn't happen can be tried again. */
  canRetry: z.boolean().default(false),
  /** Planned steps can still be cancelled. */
  canStop: z.boolean().default(false),
  /** When the next planned step is due. */
  nextAt: Timestamp.nullable().default(null)
})
export type AutomationRun = z.infer<typeof AutomationRun>

export const RunsQuery = PageInput.extend({
  key: z.string().nullable().default(null),
  status: z.enum(['all', 'failed', 'scheduled']).default('all')
})
export type RunsQuery = z.infer<typeof RunsQuery>

export const SetPausedInput = z.object({ key: z.string(), paused: z.boolean() })
export const AutomationKeyInput = z.object({ key: z.string() })

const HourMinute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM')

/** Shared by every automation: when the business is open (business timezone). */
export const AutomationSettings = z.object({
  businessHours: z
    .object({
      /** 0 = Sunday … 6 = Saturday. */
      days: z.array(z.number().int().min(0).max(6)).min(1, 'Choose at least one day').max(7),
      from: HourMinute,
      to: HourMinute
    })
    .refine((h) => h.from < h.to, { message: 'Opening time must be before closing time' })
})
export type AutomationSettings = z.infer<typeof AutomationSettings>

/** The Automations overview: what is on, what ran, what waits, what is broken. */
export const AutomationsOverview = z.object({
  automations: z.object({ on: z.number().int(), paused: z.number().int(), blocked: z.number().int() }),
  workflows: z.object({ on: z.number().int(), paused: z.number().int(), total: z.number().int() }),
  last24h: z.object({ succeeded: z.number().int(), failed: z.number().int(), skipped: z.number().int() }),
  /** Planned steps waiting for their time. */
  scheduled: z.number().int(),
  /** Background jobs, from the queue. Null when the queue can't be reached. */
  queue: z.object({ waiting: z.number().int(), running: z.number().int(), failed: z.number().int() }).nullable(),
  /** Whether the background worker reported in during the last 2 minutes. */
  workerOnline: z.boolean(),
  recentFailures: z.array(AutomationRun),
  problems: z.array(z.object({ kind: z.string(), name: z.string(), message: z.string() }))
})
export type AutomationsOverview = z.infer<typeof AutomationsOverview>
