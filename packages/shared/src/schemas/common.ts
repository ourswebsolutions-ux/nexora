import { z } from 'zod'

/**
 * Conventions shared by every contract:
 * - Money is a plain number in the business currency (Business.currency), rounded to 2 decimals.
 *   The server stores DECIMAL(14,2) and serialises it as a number.
 * - Timestamps are ISO-8601 strings in UTC. Calendar days (DateRange) are YYYY-MM-DD in the
 *   business timezone.
 */
export const Id = z.string().min(1)
export const Timestamp = z.string().datetime({ offset: true })
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
export const Ok = z.object({ ok: z.literal(true) })
export const Empty = z.object({})
export const IdInput = z.object({ id: Id })

export const DateRange = z
  .object({ from: Day, to: Day })
  .refine((r) => r.from <= r.to, { message: 'The start date must be before the end date' })
export type DateRange = z.infer<typeof DateRange>

export const Granularity = z.enum(['day', 'week', 'month'])
export type Granularity = z.infer<typeof Granularity>

export const Tone = z.enum(['neutral', 'success', 'warning', 'danger', 'info'])
export type Tone = z.infer<typeof Tone>

export const PageInput = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(100).default(25)
})

export const paged = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1)
  })
export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number }

/** A value compared with the same-length period immediately before the selected range. */
export const Trend = z.object({ value: z.number(), previous: z.number().nullable() })
export type Trend = z.infer<typeof Trend>
