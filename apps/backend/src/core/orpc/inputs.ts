import { z } from "zod"

/** `limit` input: coerced positive int with a per-procedure default. */
export const limitInput = (defaultValue: number) =>
	z.object({
		limit: z.coerce.number().int().positive().default(defaultValue),
	})

/** `days` input: lookback window in days, capped at a year. */
export const daysInput = z.object({
	days: z.coerce.number().int().positive().max(365).default(30),
})

/**
 * Cursor-paged list input. `cursor` is an opaque resume token: absent = first
 * page; the client treats a null cursor in the response as "no more pages".
 */
export const cursorPageInput = (defaultLimit: number) =>
	limitInput(defaultLimit).extend({
		channelId: z.string().optional(),
		cursor: z.string().optional(),
	})
