/**
 * user-summary: one LLM-written sentence per member per day.
 *
 * ## Why this replaced the Hindsight bank
 *
 * The bank answered "was this kind of message allowed here?" semantically, and
 * it cost a separate service, an embedding endpoint, a reranker, a backfill
 * script, a watermark table and a prune loop to do it. Measured on the live
 * bank it held 2356 documents for a guild whose daily traffic is a few hundred
 * messages — the store grew faster than anyone read it, and every recall paid
 * 1.4-3.6s warm. The product question it answered ("what is this member's
 * standing here?") is answerable from the data we already have with ONE model
 * call per member per day.
 *
 * ## The cost shape, stated plainly
 *
 * One call per member who actually posted that day, not per message. On a guild
 * with ~50 daily posters that is 50 calls/day; moderation already pays one call
 * per BATCH of 25 messages. The call is bounded (`maxOutputTokens`), the input
 * is a compact digest rather than raw history, and a day with no activity
 * produces no row at all — an absent row means "nothing to summarise", never
 * "this member was clean".
 *
 * ## Why the aggregate is computed from SQL, not from the model
 *
 * The counts are facts the database already knows exactly. Handing them to the
 * model as a digest keeps the call small AND keeps the numbers auditable: the
 * sentence explains the numbers, it does not invent them. Storing both means a
 * reader can check the prose against the counts instead of trusting it.
 */

import { and, count, eq, gte, lt, sql } from "drizzle-orm"
import type { DatabaseHandle } from "../../core/database/handle.js"
import {
	messagesTable,
	userDailySummariesTable,
	verdictsTable,
} from "../../core/database/schema.js"
import { createChildLogger } from "../../core/logger/index.js"

const logger = createChildLogger("user-summary")

/** The `day` key format: `YYYY-MM-DD`, in the database's timezone. */
export type SummaryDay = string

/**
 * What one member did on one day, as the model receives it.
 *
 * Every field is a number the database counted. `top_categories` is ordered by
 * frequency and capped, because the point of the digest is that it is short
 * enough to fit in a prompt next to a dozen peers.
 */
export interface UserDayDigest {
	userId: string
	guildId: string
	day: SummaryDay
	username: string
	messageCount: number
	deletedCount: number
	cleanCount: number
	errorCount: number
	channelCount: number
	topCategories: Array<{ name: string; count: number }>
	topFlags: Array<{ name: string; count: number }>
	firstMessageAt: number
	lastMessageAt: number
}

/** A stored row, flattened to what the API and the UI render. */
export interface UserDaySummary {
	userId: string
	guildId: string
	day: SummaryDay
	username: string
	summary: string
	messageCount: number
	deletedCount: number
	cleanCount: number
	errorCount: number
	topCategories: string[]
	model: string | null
	createdAt: number
}

const MAX_CATEGORIES = 5

/**
 * Members who posted on `day`, with their counts, in one pass.
 *
 * ## Why the day boundary is computed in JS and not in SQL
 *
 * `created_at` is epoch milliseconds in a `bigint`. Postgres could bucket it
 * with `to_char(to_timestamp(...))`, but that reads the value in the SESSION
 * timezone, so the bucket a row lands in depends on the connection — the exact
 * class of off-by-hours bug `localDay` exists to prevent. The range query is
 * instead bounded by the epoch bounds of the local day, and the grouping is a
 * plain GROUP BY on `user_id`.
 *
 * ## Why there is no `HAVING` filter on the message count
 *
 * A member with one message still gets a summary. The sentence for that member
 * is legitimately "one message, nothing flagged"; suppressing it would make the
 * table's absence ambiguous between "quiet member" and "never summarised".
 */
export async function collectDayDigest(
	db: DatabaseHandle,
	input: { day: SummaryDay; guildId?: string },
): Promise<UserDayDigest[]> {
	const { start, end } = dayBounds(input.day)
	const scope = [
		gte(messagesTable.created_at, start),
		lt(messagesTable.created_at, end),
	]
	if (input.guildId) scope.push(eq(messagesTable.guild_id, input.guildId))

	const rows = await db
		.select({
			userId: messagesTable.user_id,
			guildId: messagesTable.guild_id,
			// Newest name wins: a member who renamed mid-day is summarised
			// under the name they carry at the end of it.
			username: sql<string>`(array_agg(${messagesTable.username} ORDER BY ${messagesTable.created_at} DESC))[1]`,
			messageCount: count(),
			channelCount: sql<number>`COUNT(DISTINCT ${messagesTable.channel_id})::int`,
			firstMessageAt: sql<number>`MIN(${messagesTable.created_at})::bigint`,
			lastMessageAt: sql<number>`MAX(${messagesTable.created_at})::bigint`,
			deletedCount: sql<number>`COUNT(*) FILTER (WHERE ${verdictsTable.status} = 'deleted')::int`,
			cleanCount: sql<number>`COUNT(*) FILTER (WHERE ${verdictsTable.status} = 'clean')::int`,
			errorCount: sql<number>`COUNT(*) FILTER (WHERE ${verdictsTable.status} = 'error')::int`,
		})
		.from(messagesTable)
		.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(and(...scope))
		.groupBy(messagesTable.user_id, messagesTable.guild_id)
		.orderBy(messagesTable.user_id)

	// Categories and flags are counted off the VERDICT rows in a separate read,
	// not unnested into this one: a LATERAL unnest of `categories` duplicates the
	// message row per category, which would turn `COUNT(*)` into a count of
	// labels rather than of messages. Keeping the two reads apart is what makes
	// `messageCount` and `topCategories` agree.
	const frequencies = await categoryFrequencies(db, input, start, end)
	return rows.map((row) => ({
		userId: row.userId,
		guildId: row.guildId,
		day: input.day,
		username: row.username ?? row.userId,
		messageCount: Number(row.messageCount),
		deletedCount: Number(row.deletedCount),
		cleanCount: Number(row.cleanCount),
		errorCount: Number(row.errorCount),
		channelCount: Number(row.channelCount),
		topCategories: frequencies.categories.get(row.userId) ?? [],
		topFlags: frequencies.flags.get(row.userId) ?? [],
		firstMessageAt: Number(row.firstMessageAt),
		lastMessageAt: Number(row.lastMessageAt),
	}))
}

/**
 * Per-member category and flag frequencies for one day.
 *
 * Counted over VERDICT rows, one row per message, so a category that appears
 * once on one message counts once. Doing this off the digest join is what keeps
 * the counts honest: the digest's LATERAL unnest duplicates the message row per
 * category, so `COUNT(*)` there is not a message count.
 */
async function categoryFrequencies(
	db: DatabaseHandle,
	input: { day: SummaryDay; guildId?: string },
	start: number,
	end: number,
): Promise<{
	categories: Map<string, Array<{ name: string; count: number }>>
	flags: Map<string, Array<{ name: string; count: number }>>
}> {
	const scope = [
		gte(messagesTable.created_at, start),
		lt(messagesTable.created_at, end),
	]
	if (input.guildId) scope.push(eq(messagesTable.guild_id, input.guildId))
	const rows = await db
		.select({
			userId: messagesTable.user_id,
			categories: verdictsTable.categories,
			flags: verdictsTable.flags,
		})
		.from(verdictsTable)
		.innerJoin(messagesTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(and(...scope))
	const categories = new Map<string, Map<string, number>>()
	const flags = new Map<string, Map<string, number>>()
	const bump = (
		into: Map<string, Map<string, number>>,
		userId: string,
		values: string[],
	): void => {
		const perUser = into.get(userId) ?? new Map<string, number>()
		// A verdict's arrays can carry the same label twice; a member who posted
		// two messages in one category must count 2, not 4.
		for (const value of new Set(values)) {
			perUser.set(value, (perUser.get(value) ?? 0) + 1)
		}
		into.set(userId, perUser)
	}
	for (const row of rows) {
		if (row.categories.length > 0) {
			bump(categories, row.userId, row.categories)
		}
		if (row.flags.length > 0) bump(flags, row.userId, row.flags)
	}
	return {
		categories: rankFrequencies(categories),
		flags: rankFrequencies(flags),
	}
}

/** Descending by count, then alphabetical so equal counts are stable. */
function rankFrequencies(
	byUser: Map<string, Map<string, number>>,
): Map<string, Array<{ name: string; count: number }>> {
	const out = new Map<string, Array<{ name: string; count: number }>>()
	for (const [userId, counts] of byUser) {
		out.set(
			userId,
			[...counts.entries()]
				.map(([name, count]) => ({ name, count }))
				.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
				.slice(0, MAX_CATEGORIES),
		)
	}
	return out
}

/**
 * The epoch bounds of one local `YYYY-MM-DD`.
 *
 * Parsed field by field, never through `new Date("2026-12-08")` — that is UTC
 * midnight, which in a zone east of Greenwich starts the day seven hours early.
 */
export function dayBounds(day: SummaryDay): { start: number; end: number } {
	const [y, m, d] = day.split("-").map(Number)
	if (!y || !m || !d) {
		throw new Error(`Invalid summary day: ${day} (expected YYYY-MM-DD)`)
	}
	const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime()
	// Built from the calendar, not by adding 24h: a DST transition makes the
	// local day 23 or 25 hours long, and a fixed offset would either drop an
	// hour of messages or count the next day's first hour twice.
	const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime()
	return { start, end }
}

/**
 * The prompt for one member-day.
 *
 * Written as an instruction to describe, not to judge: the moderation verdict
 * is already recorded, and a summary that re-litigates it would give a member
 * two different accounts of the same decision. The model is told explicitly not
 * to invent facts, because the digest is the whole of what it knows.
 */
export function buildSummaryPrompt(digest: UserDayDigest): {
	system: string
	user: string
} {
	const categories =
		digest.topCategories.length > 0
			? digest.topCategories.map((c) => `${c.name} (${c.count})`).join(", ")
			: "tidak ada"
	const flags =
		digest.topFlags.length > 0
			? digest.topFlags.map((f) => `${f.name} (${f.count})`).join(", ")
			: "tidak ada"
	return {
		system: [
			"You write one short factual summary of a Discord member's day for a moderation dashboard.",
			"Write in Indonesian, 1-3 sentences, plain language.",
			"Use ONLY the numbers and labels given. Never invent a channel, a topic, a quote, or a count.",
			"If nothing was flagged, say so plainly; do not speculate about intent or character.",
			"Never recommend a punishment. The verdict is already recorded elsewhere.",
			"Answer with the summary sentence only — no heading, no bullet, no JSON.",
		].join(" "),
		user: [
			`Member: ${digest.username} (id ${digest.userId})`,
			`Tanggal: ${digest.day}`,
			`Pesan terkirim: ${digest.messageCount} di ${digest.channelCount} channel`,
			`Dihapus: ${digest.deletedCount}, dibiarkan: ${digest.cleanCount}, gagal dinilai: ${digest.errorCount}`,
			`Kategori pelanggaran: ${categories}`,
			`Flag: ${flags}`,
		].join("\n"),
	}
}

/**
 * Store one summary, replacing the row for the same (user, guild, day).
 *
 * Upsert rather than insert: a re-run for a day that was already summarised —
 * an operator backfilling, or a cron that fired twice — must correct the row,
 * not add a second one that the reader would then have to choose between.
 */
export async function saveSummary(
	db: DatabaseHandle,
	input: {
		digest: UserDayDigest
		summary: string
		model: string | null
	},
): Promise<void> {
	const now = Date.now()
	await db
		.insert(userDailySummariesTable)
		.values({
			user_id: input.digest.userId,
			guild_id: input.digest.guildId,
			day: input.digest.day,
			username: input.digest.username,
			summary: input.summary,
			message_count: input.digest.messageCount,
			deleted_count: input.digest.deletedCount,
			clean_count: input.digest.cleanCount,
			error_count: input.digest.errorCount,
			channel_count: input.digest.channelCount,
			top_categories: input.digest.topCategories.map((c) => c.name),
			top_flags: input.digest.topFlags.map((f) => f.name),
			model: input.model,
			created_at: now,
			updated_at: now,
		})
		.onConflictDoUpdate({
			target: [
				userDailySummariesTable.user_id,
				userDailySummariesTable.guild_id,
				userDailySummariesTable.day,
			],
			set: {
				username: input.digest.username,
				summary: input.summary,
				message_count: input.digest.messageCount,
				deleted_count: input.digest.deletedCount,
				clean_count: input.digest.cleanCount,
				error_count: input.digest.errorCount,
				channel_count: input.digest.channelCount,
				top_categories: input.digest.topCategories.map((c) => c.name),
				top_flags: input.digest.topFlags.map((f) => f.name),
				model: input.model,
				updated_at: now,
			},
		})
	logger.debug(
		{ userId: input.digest.userId, day: input.digest.day },
		"Stored user day summary",
	)
}

/** Rows for one member, newest first. */
export async function readUserSummaries(
	db: DatabaseHandle,
	input: { userId: string; guildId?: string; limit: number },
): Promise<UserDaySummary[]> {
	const scope = [eq(userDailySummariesTable.user_id, input.userId)]
	if (input.guildId) {
		scope.push(eq(userDailySummariesTable.guild_id, input.guildId))
	}
	const rows = await db
		.select()
		.from(userDailySummariesTable)
		.where(and(...scope))
		.orderBy(sql`${userDailySummariesTable.day} DESC`)
		.limit(input.limit)
	return rows.map((row) => ({
		userId: row.user_id,
		guildId: row.guild_id,
		day: row.day,
		username: row.username,
		summary: row.summary,
		messageCount: Number(row.message_count),
		deletedCount: Number(row.deleted_count),
		cleanCount: Number(row.clean_count),
		errorCount: Number(row.error_count),
		topCategories: row.top_categories ?? [],
		model: row.model,
		createdAt: Number(row.created_at),
	}))
}
