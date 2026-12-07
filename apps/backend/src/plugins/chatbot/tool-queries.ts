/** chatbot tool queries: each tool's actual SQL, one function per tool. */

import type { SQL } from "drizzle-orm"
import {
	and,
	asc,
	avg,
	count,
	countDistinct,
	desc,
	eq,
	gt,
	gte,
	ilike,
	inArray,
	isNotNull,
	lt,
	max,
	or,
	sql,
	sum,
} from "drizzle-orm"
import { getDatabase } from "../../core/database/drizzle.js"
import {
	analysisAttemptsTable,
	attachmentsTable,
	channelCulturesTable,
	messageEditsTable,
	messageReviewsTable,
	messagesTable,
	moderationActionsTable,
	reactionsTable,
	userProfilesTable,
	verdictsTable,
} from "../../core/database/schema.js"
import { getMemoryService } from "../memory/runtime.js"
import { searchPatterns, uniqueSearchTerms } from "./tool-args.js"

function scopeMessages(guildId?: string, channelId?: string): SQL[] {
	const conditions: SQL[] = []
	if (guildId) conditions.push(eq(messagesTable.guild_id, guildId))
	if (channelId)
		conditions.push(
			or(
				eq(messagesTable.channel_id, channelId),
				eq(messagesTable.thread_id, channelId),
			)!,
		)
	return conditions
}

// ── Tool executors ──────────────────────────────────────────
export async function serverStats(
	guildId?: string,
	channelId?: string,
): Promise<string> {
	const db = getDatabase()
	const scope = scopeMessages(guildId, channelId)
	// The verdict counts join through `messages` because the scope is stated in
	// message columns (guild_id/channel_id) and `verdicts` carries neither.
	const verdictScope = (status: "deleted" | "clean") =>
		and(
			eq(verdictsTable.status, status),
			inArray(
				verdictsTable.message_id,
				db
					.select({ id: messagesTable.id })
					.from(messagesTable)
					.where(and(...scope)),
			),
		)
	const [totalRows, activeRows, flaggedRows, cleanRows] = await Promise.all([
		db
			.select({ n: count() })
			.from(messagesTable)
			.where(and(...scope)),
		// `distinct: ["user_id"]` becomes COUNT(DISTINCT …) rather than a fetch of
		// unique rows — same number, one value instead of N.
		db
			.select({ n: countDistinct(messagesTable.user_id) })
			.from(messagesTable)
			.where(and(...scope)),
		db
			.select({ n: count() })
			.from(verdictsTable)
			.where(verdictScope("deleted")),
		db.select({ n: count() }).from(verdictsTable).where(verdictScope("clean")),
	])
	return JSON.stringify({
		total_messages: totalRows[0]?.n ?? 0,
		active_users: activeRows[0]?.n ?? 0,
		flagged: flaggedRows[0]?.n ?? 0,
		clean: cleanRows[0]?.n ?? 0,
	})
}

export async function topChannels(
	guildId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	const rows = await db
		.select({ channel_id: messagesTable.channel_id, n: count() })
		.from(messagesTable)
		.where(and(...scopeMessages(guildId)))
		.groupBy(messagesTable.channel_id)
		// `orderBy: {_count: {channel_id: "desc"}}` ranked by the grouped count.
		.orderBy(desc(count()))
		.limit(limit)
	return JSON.stringify(
		rows.map((r) => ({ channel_id: r.channel_id, count: r.n })),
	)
}

export async function recentActivity(
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	const rows = await db
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			user_id: messagesTable.user_id,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(and(...scopeMessages(guildId, channelId)))
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

export async function topFlagged(
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	// Prisma selected a nested `messages { … }` relation off each verdict. There
	// is no Drizzle equivalent, so this is an explicit inner join — safe because
	// `verdicts.message_id` is the PK of a to-one relation, so a deleted verdict
	// without a message row cannot exist.
	//
	// The verdict columns are aliased `verdict_*` in the SELECT because the JSON
	// handed to the model keeps both the message fields and the judgement, and
	// `status` exists on only one side here.
	const rows = await db
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			// Pipeline position — NOT the judgement. Kept so the chatbot can report
			// "still pending" honestly.
			ai_status: messagesTable.ai_status,
			created_at: messagesTable.created_at,
			verdict_status: verdictsTable.status,
			verdict_flags: verdictsTable.flags,
			verdict_analysis: verdictsTable.analysis,
			verdict_score: verdictsTable.score,
		})
		.from(verdictsTable)
		.innerJoin(messagesTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(
			and(
				eq(verdictsTable.status, "deleted"),
				...scopeMessages(guildId, channelId),
			),
		)
		// Ranked by the decision, then by how hard the model judged it. `score` is
		// a number, so this is a real ranking and not a lexical sort.
		.orderBy(desc(verdictsTable.score), desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

export async function searchMessages(
	queries: string[],
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	const patterns = searchPatterns(queries)
	if (patterns.length === 0) return JSON.stringify({ error: "query kosong" })
	const match = or(
		...patterns.map((pattern) => ilike(messagesTable.content, pattern)),
	)
	const rows = await db
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(and(match, ...scopeMessages(guildId, channelId)))
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

/**
 * Semantic search over the Hindsight bank: "have we seen something like this
 * before?". Distinct from `searchMessages`, which is a LIKE over the archive
 * and therefore only finds the words the user typed.
 *
 * Fail-open by design: when the bank is unreachable this returns an explicit
 * `unavailable: true` rather than an empty list, because "no precedent" and
 * "could not check" are different answers and only one of them is safe to
 * report as fact.
 */
export async function searchSimilarVerdicts(
	queries: string[],
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const query = queries.join(" ").trim()
	if (query.length === 0) return JSON.stringify({ error: "query kosong" })
	const memory = getMemoryService()
	// Both outcomes, always. A precedent list holding only deletions answers
	// "has this been punished" and silently omits "we left this up for two
	// years", which is the answer that actually settles a dispute.
	const outcome = await memory.recall.search({
		query,
		guildId,
		channelId,
		limit,
	})
	if (!outcome.used) {
		return JSON.stringify({
			unavailable: true,
			note: "Pencarian semantik tidak tersedia saat ini; ini BUKAN bukti bahwa kasus serupa tidak pernah ada.",
		})
	}
	const counts = { deleted: 0, flagged: 0, clean: 0 }
	for (const entry of outcome.entries) {
		const status = entry.metadata?.status
		if (status === "deleted" || status === "flagged" || status === "clean") {
			counts[status] += 1
		}
	}
	return JSON.stringify({
		count: outcome.entries.length,
		// A one-sided result is a red flag the model should mention rather than
		// report as a settled pattern.
		summary: counts,
		results: outcome.entries.map((entry) => ({
			message_id: entry.metadata?.message_id ?? null,
			status: entry.metadata?.status ?? null,
			channel_id: entry.metadata?.channel_id ?? null,
			score: entry.reranker,
			text: entry.text,
		})),
	})
}

export async function searchUsers(
	queries: string[],
	guildId?: string,
	limit = 5,
): Promise<string> {
	const terms = uniqueSearchTerms(
		queries.flatMap((query) => [query, ...query.split(/\s+/)]),
	)
	const patterns = searchPatterns(terms)
	if (patterns.length === 0) return JSON.stringify({ error: "query kosong" })
	const match = or(
		...patterns.map((pattern) => ilike(messagesTable.username, pattern)),
	)
	const rows = await getDatabase()
		.select({
			user_id: messagesTable.user_id,
			username: messagesTable.username,
			message_count: count(),
			last_seen: max(messagesTable.created_at),
		})
		.from(messagesTable)
		.where(and(match, ...scopeMessages(guildId)))
		.groupBy(messagesTable.user_id, messagesTable.username)
		.orderBy(desc(max(messagesTable.created_at)))
		.limit(limit)
	return JSON.stringify(rows)
}

export async function userMessages(
	userId?: string,
	guildId?: string,
	channelId?: string,
	limit = 10,
): Promise<string> {
	const db = getDatabase()
	if (!userId) return JSON.stringify({ error: "userId wajib" })
	const rows = await db
		.select({
			id: messagesTable.id,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(
			and(
				eq(messagesTable.user_id, userId),
				...scopeMessages(guildId, channelId),
			),
		)
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

export async function userProfile(
	userId?: string,
	guildId?: string,
): Promise<string> {
	const db = getDatabase()
	if (!userId) return JSON.stringify({ error: "userId wajib" })
	const rows = await db
		.select({
			user_id: userProfilesTable.user_id,
			guild_id: userProfilesTable.guild_id,
			profile_summary: userProfilesTable.profile_summary,
			last_analyzed_at: userProfilesTable.last_analyzed_at,
		})
		.from(userProfilesTable)
		.where(
			guildId
				? and(
						eq(userProfilesTable.user_id, userId),
						eq(userProfilesTable.guild_id, guildId),
					)
				: eq(userProfilesTable.user_id, userId),
		)
		.limit(1)
	return JSON.stringify(rows[0] ?? { error: "profil tidak ditemukan" })
}

export async function userReputation(
	_userId?: string,
	_guildId?: string,
): Promise<string> {
	// The per-user reputation feature (trust scores, streaks, infractions) was
	// removed from the gateway (migration 0016 drops user_reputations). Return
	// an honest "unavailable" answer from the derived moderation signals instead
	// of querying the now-dropped table.
	return JSON.stringify({
		available: false,
		message:
			"Skor trust/skala reputasi per-user telah dihapus dari sistem. Gunakan rasio pesan ter-flag vs total untuk menilai risiko (lihat dashboard Users).",
	})
}

export async function channelCulture(
	channelId?: string,
	guildId?: string,
): Promise<string> {
	const db = getDatabase()
	if (!channelId) return JSON.stringify({ error: "channelId wajib" })
	const rows = await db
		.select({
			channel_id: channelCulturesTable.channel_id,
			culture_summary: channelCulturesTable.culture_summary,
			last_analyzed_at: channelCulturesTable.last_analyzed_at,
		})
		.from(channelCulturesTable)
		.where(
			and(
				eq(channelCulturesTable.channel_id, channelId),
				guildId ? eq(channelCulturesTable.guild_id, guildId) : undefined,
			),
		)
		.limit(1)
	return JSON.stringify(rows[0] ?? { error: "culture tidak ditemukan" })
}

export async function messageDetail(
	messageId?: string,
	guildId?: string,
	channelId?: string,
): Promise<string> {
	const db = getDatabase()
	if (!messageId) return JSON.stringify({ error: "messageId wajib" })
	const rows = await db
		.select({
			id: messagesTable.id,
			guild_id: messagesTable.guild_id,
			channel_id: messagesTable.channel_id,
			user_id: messagesTable.user_id,
			username: messagesTable.username,
			content: sql<string>`COALESCE(${messagesTable.edited_content}, ${messagesTable.content})`,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
			ai_moderation_flags: messagesTable.ai_moderation_flags,
			ai_moderation_score: messagesTable.ai_moderation_score,
			ai_categories: messagesTable.ai_categories,
			ai_analysis: messagesTable.ai_analysis,
			ai_confidence: messagesTable.ai_confidence,
		})
		.from(messagesTable)
		.where(
			and(
				eq(messagesTable.id, messageId),
				...scopeMessages(guildId, channelId),
			),
		)
		.limit(1)
	return JSON.stringify(rows[0] ?? { error: "pesan tidak ditemukan" })
}

export async function messageReviews(
	guildId?: string,
	status?: string,
	limit = 10,
): Promise<string> {
	const db = getDatabase()
	const conditions: SQL[] = []
	if (guildId) conditions.push(eq(messageReviewsTable.guild_id, guildId))
	if (status) {
		conditions.push(
			eq(
				messageReviewsTable.status,
				status as "pending" | "approved" | "rejected",
			),
		)
	}
	const rows = await db
		.select({
			id: messageReviewsTable.id,
			message_id: messageReviewsTable.message_id,
			reviewer_id: messageReviewsTable.reviewer_id,
			status: messageReviewsTable.status,
			notes: messageReviewsTable.notes,
			created_at: messageReviewsTable.created_at,
			reviewed_at: messageReviewsTable.reviewed_at,
		})
		.from(messageReviewsTable)
		.where(and(...conditions))
		.orderBy(desc(messageReviewsTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

export async function moderationTimeline(
	guildId?: string,
	channelId?: string,
	days = 14,
): Promise<string> {
	const db = getDatabase()
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	// LEFT JOIN, not inner: an unjudged message still counts toward the day's
	// total, it just contributes no flagged/clean. Prisma's nested
	// `verdicts: {select}` was exactly this semantics.
	const rows = await db
		.select({
			created_at: messagesTable.created_at,
			verdict_status: verdictsTable.status,
		})
		.from(messagesTable)
		.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(
			and(
				...scopeMessages(guildId, channelId),
				gte(messagesTable.created_at, since),
			),
		)
	// Bucketed in JS rather than with date_trunc: the builder has no time-bucket
	// expression, and grouping here keeps the result identical to the SQL it
	// replaces without approximating the date format.
	const byDay = new Map<
		string,
		{
			total: number
			flagged: number
			clean: number
		}
	>()
	for (const r of rows) {
		const day = new Date(Number(r.created_at)).toISOString().slice(0, 10)
		const bucket = byDay.get(day) ?? { total: 0, flagged: 0, clean: 0 }
		bucket.total += 1
		if (r.verdict_status === "deleted") bucket.flagged += 1
		if (r.verdict_status === "clean") bucket.clean += 1
		byDay.set(day, bucket)
	}
	return JSON.stringify(
		[...byDay.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([day, v]) => ({ day, ...v })),
	)
}

/**
 * Search attachment rows by filename or MIME type.
 *
 * Attachments were previously unreachable from the chatbot even though the
 * table is populated for every captured upload, so "ada yang kirim gambar X?"
 * could only be answered by guessing from message text.
 */
export async function searchAttachments(
	queries: string[],
	guildId?: string,
	channelId?: string,
	limit = 10,
): Promise<string> {
	const patterns = searchPatterns(queries)
	const conditions: SQL[] = []
	if (guildId) conditions.push(eq(attachmentsTable.guild_id, guildId))
	if (channelId) conditions.push(eq(attachmentsTable.channel_id, channelId))
	if (patterns.length > 0) {
		const match = or(
			...patterns.flatMap((pattern) => [
				ilike(attachmentsTable.filename, pattern),
				ilike(attachmentsTable.type, pattern),
			]),
		)
		if (match) conditions.push(match)
	}
	const rows = await getDatabase()
		.select({
			id: attachmentsTable.id,
			message_id: attachmentsTable.message_id,
			filename: attachmentsTable.filename,
			type: attachmentsTable.type,
			size_bytes: attachmentsTable.size,
			channel_id: attachmentsTable.channel_id,
			user_id: attachmentsTable.user_id,
			created_at: attachmentsTable.created_at,
		})
		.from(attachmentsTable)
		.where(and(...conditions))
		.orderBy(desc(attachmentsTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

/**
 * Surrounding messages for one message, in the same channel.
 *
 * Two queries rather than a window function: the anchor's own `created_at`
 * is read first, so the "before" and "after" halves can each use the
 * `(channel_id, created_at, id)` index directly instead of sorting the
 * channel. Rows are then re-sorted by time so the model reads them in order.
 */
export async function messageContext(
	messageId?: string,
	before = 5,
	after = 5,
	guildId?: string,
	channelId?: string,
): Promise<string> {
	if (!messageId) return JSON.stringify({ error: "messageId wajib" })
	const db = getDatabase()
	const columns = {
		id: messagesTable.id,
		username: messagesTable.username,
		user_id: messagesTable.user_id,
		content: sql<string>`COALESCE(${messagesTable.edited_content}, ${messagesTable.content})`,
		created_at: messagesTable.created_at,
		ai_status: messagesTable.ai_status,
		channel_id: messagesTable.channel_id,
		guild_id: messagesTable.guild_id,
		thread_id: messagesTable.thread_id,
	}
	const [anchor] = await db
		.select(columns)
		.from(messagesTable)
		.where(
			and(
				eq(messagesTable.id, messageId),
				...scopeMessages(guildId, channelId),
			),
		)
		.limit(1)
	if (!anchor) return JSON.stringify({ error: "pesan tidak ditemukan" })
	const location = and(
		eq(messagesTable.guild_id, anchor.guild_id),
		eq(messagesTable.channel_id, anchor.channel_id),
		sql`${messagesTable.thread_id} IS NOT DISTINCT FROM ${anchor.thread_id}`,
	)
	// Timestamp + id is a total order. Keep the anchor exactly once, even
	// when several messages have the same timestamp or either window is zero.
	const [previous, following] = await Promise.all([
		db
			.select(columns)
			.from(messagesTable)
			.where(
				and(
					location,
					or(
						lt(messagesTable.created_at, anchor.created_at),
						and(
							eq(messagesTable.created_at, anchor.created_at),
							lt(messagesTable.id, anchor.id),
						),
					),
				),
			)
			.orderBy(desc(messagesTable.created_at), desc(messagesTable.id))
			.limit(before),
		db
			.select(columns)
			.from(messagesTable)
			.where(
				and(
					location,
					or(
						gt(messagesTable.created_at, anchor.created_at),
						and(
							eq(messagesTable.created_at, anchor.created_at),
							gt(messagesTable.id, anchor.id),
						),
					),
				),
			)
			.orderBy(asc(messagesTable.created_at), asc(messagesTable.id))
			.limit(after),
	])
	return JSON.stringify({
		channel_id: anchor.channel_id,
		thread_id: anchor.thread_id,
		messages: [...previous.reverse(), anchor, ...following],
	})
}

/** Messages that were actually deleted, with the reason the verdict recorded. */
export async function deletedMessages(
	guildId?: string,
	channelId?: string,
	days = 7,
	limit = 10,
): Promise<string> {
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	const rows = await getDatabase()
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			user_id: messagesTable.user_id,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			deleted_at: messagesTable.deleted_at,
			verdict_categories: verdictsTable.categories,
			verdict_flags: verdictsTable.flags,
			verdict_reason: verdictsTable.reason,
			verdict_score: verdictsTable.score,
		})
		.from(messagesTable)
		.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(
			and(
				...scopeMessages(guildId, channelId),
				or(
					eq(verdictsTable.status, "deleted"),
					isNotNull(messagesTable.deleted_at),
				),
				gte(messagesTable.created_at, since),
			),
		)
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

/** Per-user tally of deleted vs clean messages and the categories involved. */
export async function userViolations(
	userId?: string,
	guildId?: string,
): Promise<string> {
	if (!userId) return JSON.stringify({ error: "userId wajib" })
	const db = getDatabase()
	const rows = await db
		.select({
			status: verdictsTable.status,
			categories: verdictsTable.categories,
			flags: verdictsTable.flags,
		})
		.from(verdictsTable)
		.innerJoin(messagesTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(and(eq(messagesTable.user_id, userId), ...scopeMessages(guildId)))

	let deleted = 0
	let clean = 0
	const categories = new Map<string, number>()
	const flags = new Map<string, number>()
	for (const row of rows) {
		if (row.status === "deleted") deleted += 1
		else if (row.status === "clean") clean += 1
		for (const category of row.categories ?? []) {
			categories.set(category, (categories.get(category) ?? 0) + 1)
		}
		for (const flag of row.flags ?? []) {
			flags.set(flag, (flags.get(flag) ?? 0) + 1)
		}
	}
	const ranked = (m: Map<string, number>) =>
		[...m.entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, 5)
			.map(([name, n]) => ({ name, count: n }))
	const total = deleted + clean
	return JSON.stringify({
		user_id: userId,
		total_analyzed: total,
		deleted,
		clean,
		// The ratio is what the model should quote: it is scale-free, so a user
		// with 3 deleted out of 3 reads differently from 3 out of 300.
		deleted_ratio: total > 0 ? Number((deleted / total).toFixed(3)) : null,
		top_categories: ranked(categories),
		top_flags: ranked(flags),
	})
}

/** How flagged messages split across categories over a window. */
export async function flaggedByCategory(
	guildId?: string,
	channelId?: string,
	days = 30,
): Promise<string> {
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	const rows = await getDatabase()
		.select({ categories: verdictsTable.categories })
		.from(verdictsTable)
		.innerJoin(messagesTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(
			and(
				eq(verdictsTable.status, "deleted"),
				...scopeMessages(guildId, channelId),
				gte(messagesTable.created_at, since),
			),
		)
	const counts = new Map<string, number>()
	let flagged = 0
	for (const row of rows) {
		flagged += 1
		for (const category of row.categories ?? []) {
			counts.set(category, (counts.get(category) ?? 0) + 1)
		}
	}
	return JSON.stringify({
		window_days: days,
		flagged_total: flagged,
		by_category: [...counts.entries()]
			.sort((a, b) => b[1] - a[1])
			.map(([category, n]) => ({ category, count: n })),
	})
}

/** Executed (and failed) moderation actions. */
export async function moderationActions(
	guildId?: string,
	status?: string,
	actionType?: string,
	limit = 10,
): Promise<string> {
	const conditions: SQL[] = []
	if (guildId) conditions.push(eq(moderationActionsTable.guild_id, guildId))
	if (status) {
		conditions.push(
			eq(
				moderationActionsTable.status,
				status as "pending" | "executed" | "failed",
			),
		)
	}
	if (actionType) {
		conditions.push(
			eq(
				moderationActionsTable.action_type,
				actionType as "delete_message" | "reset_nickname",
			),
		)
	}
	const rows = await getDatabase()
		.select({
			id: moderationActionsTable.id,
			message_id: moderationActionsTable.message_id,
			user_id: moderationActionsTable.user_id,
			username: moderationActionsTable.username,
			action_type: moderationActionsTable.action_type,
			status: moderationActionsTable.status,
			reason: moderationActionsTable.reason,
			executed_by: moderationActionsTable.executed_by,
			error: moderationActionsTable.error,
			created_at: moderationActionsTable.created_at,
			executed_at: moderationActionsTable.executed_at,
		})
		.from(moderationActionsTable)
		.where(and(...conditions))
		.orderBy(desc(moderationActionsTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

/** The edit history of one message, oldest first. */
export async function messageEdits(
	messageId?: string,
	guildId?: string,
	channelId?: string,
): Promise<string> {
	if (!messageId) return JSON.stringify({ error: "messageId wajib" })
	const rows = await getDatabase()
		.select({
			old_content: messageEditsTable.old_content,
			edited_at: messageEditsTable.edited_at,
		})
		.from(messageEditsTable)
		.where(
			and(
				eq(messageEditsTable.message_id, messageId),
				inArray(
					messageEditsTable.message_id,
					getDatabase()
						.select({ id: messagesTable.id })
						.from(messagesTable)
						.where(and(...scopeMessages(guildId, channelId))),
				),
			),
		)
		.orderBy(asc(messageEditsTable.edited_at))
		.limit(20)
	return JSON.stringify({ message_id: messageId, edits: rows })
}

/** Reactions on one message. */
export async function messageReactions(
	messageId?: string,
	guildId?: string,
	channelId?: string,
): Promise<string> {
	if (!messageId) return JSON.stringify({ error: "messageId wajib" })
	const rows = await getDatabase()
		.select({
			emoji: reactionsTable.emoji,
			username: reactionsTable.username,
			user_id: reactionsTable.user_id,
			reaction_type: reactionsTable.reaction_type,
			created_at: reactionsTable.created_at,
		})
		.from(reactionsTable)
		.where(
			and(
				eq(reactionsTable.message_id, messageId),
				inArray(
					reactionsTable.message_id,
					getDatabase()
						.select({ id: messagesTable.id })
						.from(messagesTable)
						.where(and(...scopeMessages(guildId, channelId))),
				),
			),
		)
		.orderBy(asc(reactionsTable.created_at))
		.limit(50)
	return JSON.stringify({ message_id: messageId, reactions: rows })
}

/**
 * The most-reacted messages in a window.
 *
 * Counts only `add` rows: a reaction that was added and later removed leaves
 * two rows, and counting both would make a contentious message rank as highly
 * engaged when the community actually took it back.
 */
export async function topReacted(
	guildId?: string,
	channelId?: string,
	days = 30,
	limit = 5,
): Promise<string> {
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	const conditions: SQL[] = [
		eq(reactionsTable.reaction_type, "add"),
		gte(reactionsTable.created_at, since),
	]
	if (guildId) conditions.push(eq(reactionsTable.guild_id, guildId))
	if (channelId) conditions.push(eq(reactionsTable.channel_id, channelId))
	const db = getDatabase()
	const rows = await db
		.select({
			message_id: reactionsTable.message_id,
			channel_id: reactionsTable.channel_id,
			reactions: count(),
		})
		.from(reactionsTable)
		.where(and(...conditions))
		.groupBy(reactionsTable.message_id, reactionsTable.channel_id)
		.orderBy(desc(count()))
		.limit(limit)

	// The message bodies are fetched separately so the grouped query stays a
	// pure aggregate; an N-row lookup here is bounded by `limit`.
	const ids = rows.map((row) => row.message_id)
	const bodies =
		ids.length === 0
			? []
			: await db
					.select({
						id: messagesTable.id,
						username: messagesTable.username,
						content: messagesTable.content,
						created_at: messagesTable.created_at,
					})
					.from(messagesTable)
					.where(inArray(messagesTable.id, ids))
	const byId = new Map(bodies.map((row) => [row.id, row]))
	return JSON.stringify(
		rows.map((row) => ({
			message_id: row.message_id,
			channel_id: row.channel_id,
			reactions: row.reactions,
			username: byId.get(row.message_id)?.username ?? null,
			content: byId.get(row.message_id)?.content ?? null,
			created_at: byId.get(row.message_id)?.created_at ?? null,
		})),
	)
}

/** Message volume by hour of day (server local time). */
export async function activityHeatmap(
	guildId?: string,
	channelId?: string,
	days = 14,
): Promise<string> {
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	const rows = await getDatabase()
		.select({ created_at: messagesTable.created_at })
		.from(messagesTable)
		.where(
			and(
				...scopeMessages(guildId, channelId),
				gte(messagesTable.created_at, since),
			),
		)
	// Bucketed in JS for the same reason as the daily timeline: the builder has
	// no time-bucket expression, and this keeps the hour in the server's own
	// zone rather than forcing UTC on a community that reads it locally.
	const byHour = new Array<number>(24).fill(0)
	for (const row of rows) {
		const hour = new Date(Number(row.created_at)).getHours()
		byHour[hour] = (byHour[hour] ?? 0) + 1
	}
	const peak = byHour.indexOf(Math.max(...byHour))
	return JSON.stringify({
		window_days: days,
		peak_hour: peak,
		by_hour: byHour.map((count, hour) => ({ hour, count })),
	})
}

/** Messages inside one thread, oldest first. */
export async function threadMessages(
	threadId?: string,
	limit = 20,
	guildId?: string,
	channelId?: string,
): Promise<string> {
	if (!threadId) return JSON.stringify({ error: "threadId wajib" })
	const rows = await getDatabase()
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			user_id: messagesTable.user_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(
			and(
				eq(messagesTable.thread_id, threadId),
				...scopeMessages(guildId, channelId),
			),
		)
		.orderBy(asc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify({ thread_id: threadId, messages: rows })
}

/**
 * Whether the moderation pipeline is actually keeping up.
 *
 * Reads `analysis_attempts`, the append-only log of every model call, because
 * `messages.ai_status` only shows where a message currently sits. A backlog of
 * `pending` looks identical whether the worker is slow or dead, and this is the
 * table that tells the two apart.
 */
export async function analysisHealth(days = 7): Promise<string> {
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	const db = getDatabase()
	const [attempts, pending, byOutcome] = await Promise.all([
		db
			.select({
				total: count(),
				avg_duration: avg(analysisAttemptsTable.duration_ms),
				total_prompt_tokens: sum(analysisAttemptsTable.prompt_tokens),
			})
			.from(analysisAttemptsTable)
			.where(gte(analysisAttemptsTable.created_at, since)),
		db
			.select({ n: count() })
			.from(messagesTable)
			.where(eq(messagesTable.ai_status, "pending")),
		db
			.select({ outcome: analysisAttemptsTable.outcome, n: count() })
			.from(analysisAttemptsTable)
			.where(gte(analysisAttemptsTable.created_at, since))
			.groupBy(analysisAttemptsTable.outcome)
			.orderBy(desc(count())),
	])
	const total = Number(attempts[0]?.total ?? 0)
	return JSON.stringify({
		window_days: days,
		attempts: total,
		avg_duration_ms:
			attempts[0]?.avg_duration == null
				? null
				: Math.round(Number(attempts[0].avg_duration)),
		prompt_tokens:
			attempts[0]?.total_prompt_tokens == null
				? null
				: Number(attempts[0].total_prompt_tokens),
		by_outcome: byOutcome.map((row) => ({
			outcome: row.outcome,
			count: row.n,
		})),
		pending_backlog: pending[0]?.n ?? 0,
	})
}

/**
 * Render the tool list for the system prompt from the tool definitions.
 *
 * This list used to be hand-written, so adding a tool meant remembering to add
 * a line here too — and a tool the prompt never mentions is a tool the model
 * rarely reaches for, which is indistinguishable from the tool not existing.
 * Deriving it makes the two impossible to disagree.
 */
