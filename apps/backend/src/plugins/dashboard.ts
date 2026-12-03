/** dashboard: feature implementation and public API in one module. */

import { os } from "@orpc/server"
import {
	and,
	count,
	countDistinct,
	desc,
	eq,
	gte,
	inArray,
	sql,
} from "drizzle-orm"
import { z } from "zod"
import type { DatabaseHandle } from "../core/database/handle.js"
import {
	attachmentsTable,
	messageEditsTable,
	messagesTable,
	reactionsTable,
	userProfilesTable,
	verdictsTable,
} from "../core/database/schema.js"
import { createChildLogger } from "../core/logger/index.js"
import { limitInput } from "../core/orpc/inputs.js"
import { definePlugin } from "../core/plugins.js"
import { readChannelName } from "../core/utils/channelName.js"
import { localDay, localHour } from "../core/utils/localTime.js"

// Dashboard insights

/**
 * Insights: the panels that answer "what did the model decide, how sure was it,
 * and what happened next".
 *
 * `getStats` counts; `getLeaderboards` ranks members and channels; this reduces
 * the three questions those two cannot express:
 *
 *  - **Which categories does the model actually act on?** A flag list is the
 *    vocabulary; the ranking is what the guild is being moderated for.
 *  - **How confident is it when it acts?** A deletion at 0.55 and a deletion at
 *    0.97 are the same verdict and a very different situation.
 *  - **Did the enforcement follow through?** A `deleted` verdict is a decision;
 *    `auto_delete_state` is whether the message actually went.
 *
 * Plus the two activity trails the console has no other view of — edits and the
 * media archive — and the freshness numbers that say whether the pipeline is
 * alive at all.
 *
 * Everything here is a pure reduction over flat rows so the rules can be proven
 * without a database; the repository's only job is to hand the rows over.
 */
/** One row per verdict. `confidence` is 0..1, `categories` is `text[]`. */
export interface VerdictInsightRow {
	status: string
	confidence: number
	categories: string[]
	/** null = never claimed by the enforcer, i.e. still queued. */
	auto_delete_state: string | null
	updated_at: number
}

/** One row per stored edit, with the message it belongs to LEFT JOINed in. */
export interface EditInsightRow {
	message_id: string
	edited_at: number
	/** null when retention has purged the message the edit points at. */
	user_id: string | null
	username: string | null
	/** Newest message timestamp per member, used to pick the current name. */
	created_at: number | null
}

/** One row per `attachments.upload_status` group. */
export interface MediaInsightRow {
	status: string
	count: number
	bytes: number
}

export interface CategoryCount {
	name: string
	count: number
}

export interface ConfidenceBucket {
	/** Inclusive lower bound, in percent (0, 20, 40, …). */
	min: number
	/** Exclusive upper bound, in percent. */
	max: number
	/** Every judged (non-error) verdict in the bucket. */
	count: number
	/** How many of them the model deleted. */
	deleted: number
}

export interface ConfidenceSummary {
	buckets: ConfidenceBucket[]
	/** Mean confidence over judged verdicts, 0..1, or null when none. */
	mean: number | null
	/**
	 * Share of DELETIONS whose confidence is below 0.6, in percent. This is the
	 * number worth acting on: enforcement resting on a weak call is the case a
	 * human should look at, and an overall mean hides it.
	 */
	low_share: number | null
	judged: number
}

export interface EnforcementSummary {
	/** `deleted` verdicts the enforcer settled. */
	enforced: number
	/** `deleted` verdicts the enforcer gave up on. */
	failed: number
	/** `deleted` verdicts claimed by an enforcer that is still working. */
	in_flight: number
	/** `deleted` verdicts with no enforcement yet (null or `pending`). */
	queued: number
	/** Verdicts that called for no action. */
	clean: number
	/** Verdicts that are a failure, not a judgement. */
	error: number
	/** Denominator for the four deletion buckets. */
	deleted_total: number
}

export interface EditorEntry {
	user_id: string
	username: string
	edits: number
}

export interface EditActivity {
	/** Every stored edit row, including ones whose message is gone. */
	total: number
	/** Distinct messages edited. */
	messages: number
	/** Edits in the last seven days. */
	last_7d: number
	/** Edits with no surviving message, so no author to attribute them to. */
	orphaned: number
	top_editors: EditorEntry[]
}

export interface MediaArchive {
	total: number
	uploaded: number
	pending: number
	failed: number
	bytes: number
	/** Bytes of the uploads that actually landed. */
	uploaded_bytes: number
}

export interface Freshness {
	last_message_at: number | null
	last_verdict_at: number | null
	last_deletion_at: number | null
	/** Oldest message still waiting for a verdict — the backlog's true age. */
	oldest_waiting_at: number | null
}

export interface Insights {
	categories: CategoryCount[]
	confidence: ConfidenceSummary
	enforcement: EnforcementSummary
	edits: EditActivity
	media: MediaArchive
	freshness: Freshness
}

const CATEGORY_LIMIT = 10

const BUCKET_COUNT = 5

/** Below this, a deletion is a call the model was not sure about. */
const LOW_CONFIDENCE = 0.6

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Categories of the messages the model DELETED, ranked.
 *
 * Not every verdict's categories: a clean verdict can still carry a category
 * (the model naming what it looked at), so counting all rows would mix "what we
 * act on" with "what we noticed". This panel is the first question.
 *
 * A category is counted once per verdict. `categories` is a `text[]` with no
 * duplicates in practice, but a duplicate would otherwise double-count one
 * message in a ranking that is read as a message count.
 */
export function buildFlagCategories(
	rows: readonly VerdictInsightRow[],
	limit = CATEGORY_LIMIT,
): CategoryCount[] {
	const counts = new Map<string, number>()
	for (const row of rows) {
		if (row.status !== "deleted") continue
		for (const raw of new Set(row.categories ?? [])) {
			const name = raw.trim()
			if (name === "") continue
			counts.set(name, (counts.get(name) ?? 0) + 1)
		}
	}
	return [...counts.entries()]
		.map(([name, count]) => ({ name, count }))
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
		.slice(0, limit)
}

/** Confidence in percent, clamped: a model that returns 1.4 is still 100%. */
function confidencePercent(value: number): number {
	if (!Number.isFinite(value)) return 0
	return Math.min(100, Math.max(0, value * 100))
}

/**
 * Confidence histogram over JUDGED verdicts, plus the two summary numbers.
 *
 * Error verdicts are excluded: their confidence is a field on a failure, not a
 * judgement, and folding it in would drag the mean toward whatever the error
 * path happens to write.
 *
 * The bucket is `floor(pct / 20)` with the top edge folded into the last
 * bucket, so a 100% verdict lands in 80–100 rather than in a sixth bucket that
 * holds one row.
 */
export function buildConfidence(
	rows: readonly VerdictInsightRow[],
): ConfidenceSummary {
	const buckets: ConfidenceBucket[] = Array.from(
		{ length: BUCKET_COUNT },
		(_, i) => ({
			min: (100 / BUCKET_COUNT) * i,
			max: (100 / BUCKET_COUNT) * (i + 1),
			count: 0,
			deleted: 0,
		}),
	)
	let judged = 0
	let total = 0
	let deletions = 0
	let lowDeletions = 0
	for (const row of rows) {
		if (row.status === "error") continue
		const pct = confidencePercent(row.confidence)
		const index = Math.min(
			BUCKET_COUNT - 1,
			Math.floor(pct / (100 / BUCKET_COUNT)),
		)
		const bucket = buckets[index]
		bucket.count += 1
		judged += 1
		total += pct
		if (row.status === "deleted") {
			bucket.deleted += 1
			deletions += 1
			if (row.confidence < LOW_CONFIDENCE) lowDeletions += 1
		}
	}
	return {
		buckets,
		mean: judged > 0 ? total / judged / 100 : null,
		low_share: deletions > 0 ? (lowDeletions / deletions) * 100 : null,
		judged,
	}
}

/**
 * What happened after the verdict.
 *
 * `deleted` is a decision, `auto_delete_state` is the follow-through, and the
 * gap between them is the only place a stuck enforcer is visible. A row that
 * was never claimed has a NULL state, which is the same situation as `pending`
 * and is reported with it — both mean "queued, nothing has touched it".
 *
 * "enforced" deliberately does not say "deleted the message": the enforcer also
 * settles name-only violations by resetting the nickname and keeping the
 * message, and it writes the same `done`. Claiming a deletion here would be a
 * number the guild could check and find wrong.
 */
export function buildEnforcement(
	rows: readonly VerdictInsightRow[],
): EnforcementSummary {
	const summary: EnforcementSummary = {
		enforced: 0,
		failed: 0,
		in_flight: 0,
		queued: 0,
		clean: 0,
		error: 0,
		deleted_total: 0,
	}
	for (const row of rows) {
		if (row.status === "error") {
			summary.error += 1
			continue
		}
		if (row.status !== "deleted") {
			summary.clean += 1
			continue
		}
		summary.deleted_total += 1
		switch (row.auto_delete_state) {
			case "done":
				summary.enforced += 1
				break
			case "failed":
				summary.failed += 1
				break
			case "claimed":
				summary.in_flight += 1
				break
			default:
				// null and "pending" are the same state from the reader's side.
				summary.queued += 1
		}
	}
	return summary
}

/**
 * Edit activity.
 *
 * A member is a `user_id`, not a username: someone who renamed mid-window is one
 * editor, and their displayed name is the one on their newest message — the same
 * rule `buildLeaderboards` applies, for the same reason.
 *
 * An edit whose message is gone (retention purges `messages`; `message_edits`
 * has no foreign key) still counts toward the total and toward its day, but
 * cannot be attributed to anyone. Those are `orphaned`, counted separately
 * rather than dropped, because a total that silently excludes them would
 * disagree with the Edits tab that lists them.
 */
export function buildEditActivity(
	rows: readonly EditInsightRow[],
	limit: number,
	now: number,
): EditActivity {
	const since = now - WEEK_MS
	const messages = new Set<string>()
	const byEditor = new Map<
		string,
		{
			user_id: string
			username: string
			edits: number
		}
	>()
	const nameSeen = new Map<string, number>()
	let last7d = 0
	let orphaned = 0
	for (const row of rows) {
		messages.add(row.message_id)
		if (row.edited_at >= since) last7d += 1
		if (!row.user_id) {
			orphaned += 1
			continue
		}
		const entry = byEditor.get(row.user_id) ?? {
			user_id: row.user_id,
			// A member with no stored name is still a row; their id is the only
			// honest label left.
			username: row.username ?? row.user_id,
			edits: 0,
		}
		entry.edits += 1
		// Strictly newer, so among equal timestamps the first row wins — the
		// repository orders newest-first to make that the current name.
		const seen = nameSeen.get(row.user_id)
		const at = row.created_at ?? 0
		if (row.username && (seen === undefined || at > seen)) {
			entry.username = row.username
			nameSeen.set(row.user_id, at)
		}
		byEditor.set(row.user_id, entry)
	}
	return {
		total: rows.length,
		messages: messages.size,
		last_7d: last7d,
		orphaned,
		top_editors: [...byEditor.values()]
			.sort((a, b) => b.edits - a.edits || a.user_id.localeCompare(b.user_id))
			.slice(0, limit),
	}
}

/**
 * The media archive: what was captured, what landed, and what did not.
 *
 * `bytes` is every attachment ever captured, `uploaded_bytes` only the ones that
 * reached storage — the pair is the point, because "we archived 4 GB" and "we
 * archived 4 GB and kept 3 GB" are different claims. An unknown status is
 * counted in `total` but in none of the three buckets, so the buckets can never
 * claim more rows than exist.
 */
export function buildMediaArchive(
	rows: readonly MediaInsightRow[],
): MediaArchive {
	const media: MediaArchive = {
		total: 0,
		uploaded: 0,
		pending: 0,
		failed: 0,
		bytes: 0,
		uploaded_bytes: 0,
	}
	for (const row of rows) {
		const count = Number(row.count) || 0
		const bytes = Number(row.bytes) || 0
		media.total += count
		media.bytes += bytes
		switch (row.status) {
			case "uploaded":
				media.uploaded += count
				media.uploaded_bytes += bytes
				break
			case "pending":
				media.pending += count
				break
			case "failed":
				media.failed += count
				break
			default:
				break
		}
	}
	return media
}

/**
 * How alive the pipeline is.
 *
 * `last_verdict_at` is reduced from the verdict rows already in hand rather
 * than queried, so it cannot disagree with the panels beside it. `null` is a
 * real answer at every position — a guild with no messages has no last message
 * — and the UI has to render it as "never", not as 1970.
 */
export function buildFreshness(
	verdictRows: readonly VerdictInsightRow[],
	messageRow: {
		last_message_at: number | null
		last_deletion_at: number | null
		oldest_waiting_at: number | null
	},
): Freshness {
	let lastVerdict: number | null = null
	for (const row of verdictRows) {
		const at = Number(row.updated_at)
		if (!Number.isFinite(at)) continue
		if (lastVerdict === null || at > lastVerdict) lastVerdict = at
	}
	const num = (value: unknown): number | null => {
		if (value == null) return null
		const n = Number(value)
		return Number.isFinite(n) ? n : null
	}
	return {
		last_message_at: num(messageRow.last_message_at),
		last_verdict_at: lastVerdict,
		last_deletion_at: num(messageRow.last_deletion_at),
		oldest_waiting_at: num(messageRow.oldest_waiting_at),
	}
}

/** The whole payload, from rows the repository already has. */
export function buildInsights(
	input: {
		verdicts: readonly VerdictInsightRow[]
		edits: readonly EditInsightRow[]
		media: readonly MediaInsightRow[]
		messages: {
			last_message_at: number | null
			last_deletion_at: number | null
			oldest_waiting_at: number | null
		}
	},
	limit: number,
	now = Date.now(),
): Insights {
	return {
		categories: buildFlagCategories(input.verdicts),
		confidence: buildConfidence(input.verdicts),
		enforcement: buildEnforcement(input.verdicts),
		edits: buildEditActivity(input.edits, limit, now),
		media: buildMediaArchive(input.media),
		freshness: buildFreshness(input.verdicts, input.messages),
	}
}

// Leaderboards

/**
 * Leaderboards for the dashboard: who the model deletes, who posts most, and
 * which channels carry the deletions.
 *
 * The reduction lives in shared contracts rather than in the repository because this is
 * the part with rules in it, and the rules have to be provable without a
 * database. The repository's only job is to hand over one flat row per message.
 *
 * Four decisions, each one a way the naive version reads wrong:
 *
 *  - **A member is a `user_id`, not a username.** Grouping by
 *    (user_id, username) splits a member who renamed into two rows, so one
 *    offender appears twice and neither row is their real total. The displayed
 *    name is the one from their newest message, so the row shows who they are
 *    now.
 *  - **A channel is a `channel_id`.** The name lives in `messages.metadata`, and
 *    a message captured without it must not become a second bucket for the same
 *    channel. `getStats().top_channels` deliberately keeps those apart (it
 *    reproduces the old GROUP BY key exactly); a leaderboard must not, because
 *    there is no legacy number to stay faithful to.
 *  - **"Deleted" is the verdict, not `messages.deleted_at`.** A moderator
 *    deleting something by hand is not the model's finding, and this panel ranks
 *    the model's findings.
 *  - **Members with nothing deleted are not offenders.** A "top offenders" list
 *    padded with clean senders would be a lie told by sorting.
 */
/**
 * One row per member, already counted by the database.
 *
 * The merge — "which name is current", "how many of this member's messages did
 * the model delete" — happens in SQL, because doing it here meant reading every
 * message row into the heap. At 39.5k messages that was ~100 MB per dashboard
 * load against a ~560 MB V8 ceiling, and the process aborted instead.
 */
export interface UserLeaderboardAggregate {
	user_id: string
	/** Newest stored name, or null when this member never had one. */
	username: string | null
	total: number
	deleted: number
}

/** One row per channel, with the newest metadata seen for it. */
export interface ChannelLeaderboardAggregate {
	channel_id: string
	metadata: string | null
	total: number
	deleted: number
}

export interface UserLeaderboardEntry {
	user_id: string
	username: string
	/** Messages this member sent. */
	total: number
	/** How many of them the model deleted. */
	deleted: number
}

export interface ChannelLeaderboardEntry {
	channel_id: string
	channel_name: string
	total: number
	deleted: number
}

export interface Leaderboards {
	top_offenders: UserLeaderboardEntry[]
	most_active: UserLeaderboardEntry[]
	problem_channels: ChannelLeaderboardEntry[]
}

/** Both rankings sort the same counts, in opposite order of emphasis. */
type Counts = {
	total: number
	deleted: number
}

const byDeleted = (a: Counts, b: Counts) =>
	b.deleted - a.deleted || b.total - a.total

const byTotal = (a: Counts, b: Counts) =>
	b.total - a.total || b.deleted - a.deleted

export function buildLeaderboards(
	userRows: readonly UserLeaderboardAggregate[],
	channelRows: readonly ChannelLeaderboardAggregate[],
	limit: number,
): Leaderboards {
	// `count(*)` and `count(*) FILTER (...)` arrive as bigint, which pg hands
	// back as a string. Coerced here so the ranking arithmetic is numeric.
	const users: UserLeaderboardEntry[] = userRows.map((r) => ({
		user_id: r.user_id,
		// A member with no stored username is still a row on this list; their id
		// is the only honest label left.
		username: r.username ?? r.user_id,
		total: Number(r.total),
		deleted: Number(r.deleted),
	}))
	const channels: ChannelLeaderboardEntry[] = channelRows.map((r) => ({
		channel_id: r.channel_id,
		// The name lives inside `metadata`, which is a text column holding JSON;
		// the newest row per channel is the one that names it.
		channel_name: readChannelName(r.metadata) ?? r.channel_id,
		total: Number(r.total),
		deleted: Number(r.deleted),
	}))
	return {
		top_offenders: [...users]
			.filter((u) => u.deleted > 0)
			.sort(byDeleted)
			.slice(0, limit),
		// Everyone who posted, deleted or not — this list answers "who is
		// carrying the conversation", not "who is a problem".
		most_active: [...users].sort(byTotal).slice(0, limit),
		problem_channels: [...channels]
			.filter((c) => c.deleted > 0)
			.sort(byDeleted)
			.slice(0, limit),
	}
}

// Repository

export class DashboardRepository {
	constructor(private readonly db: DatabaseHandle) {}
	async getStats() {
		const oneDayAgo = Date.now() - 86400000
		// Total messages, with the moderation OUTCOME broken out from the joined
		// `verdicts` table and the PIPELINE position from messages.ai_status.
		//
		// These used to be `ai_status = 'flagged' / 'clean' / 'warn' / 'error' /
		// 'processing'`. Since the rewrite the worker only ever writes `analyzed`
		// to that column, so every one of those counters was permanently 0 and the
		// dashboard reported a clean, quiet guild regardless of what the model
		// actually decided.
		//
		// `flagged`/`warned` both count the actionable verdict (`deleted`), which is
		// the only non-pass outcome left now that the status enum is
		// clean|deleted|error. The two response keys are kept so the frontend
		// contract does not shift; they are the same number by construction.
		//
		// The old query was a single pass of `COUNT(*) FILTER (...)` over the
		// messages x verdicts join. Prisma has no FILTER, so the two dimensions are
		// counted separately: verdict statuses from `verdicts.groupBy` (one row per
		// message, since message_id is that table's primary key) and pipeline states
		// from `messages.groupBy`. An unanalysed message has no verdict row, so the
		// verdict groups sum to fewer rows than `total_messages` -- exactly as they
		// did under the LEFT JOIN.
		const [
			verdictGroups,
			pipelineGroups,
			totalMessages,
			allUsers,
			recent,
			recentFlagged,
			recentUsers,
		] = await Promise.all([
			this.db
				.select({ status: verdictsTable.status, n: count() })
				.from(verdictsTable)
				.groupBy(verdictsTable.status),
			this.db
				.select({ ai_status: messagesTable.ai_status, n: count() })
				.from(messagesTable)
				.groupBy(messagesTable.ai_status),
			this.db.select({ n: count() }).from(messagesTable),
			// `distinct: ["user_id"]` becomes COUNT(DISTINCT …): the same number,
			// one row instead of N.
			this.db
				.select({ n: countDistinct(messagesTable.user_id) })
				.from(messagesTable),
			this.db
				.select({ n: count() })
				.from(messagesTable)
				.where(gte(messagesTable.created_at, oneDayAgo)),
			// The nested `messages: {created_at: …}` filter becomes an EXISTS, so a
			// deleted verdict is counted once no matter how the join is written.
			this.db
				.select({ n: count() })
				.from(verdictsTable)
				.where(
					and(
						eq(verdictsTable.status, "deleted"),
						sql`EXISTS (SELECT 1 FROM ${messagesTable} m WHERE m.id = ${verdictsTable.message_id} AND m.created_at >= ${oneDayAgo})`,
					),
				),
			this.db
				.select({ n: countDistinct(messagesTable.user_id) })
				.from(messagesTable)
				.where(gte(messagesTable.created_at, oneDayAgo)),
		])
		const byVerdictStatus: Record<string, number> = {}
		for (const g of verdictGroups) {
			byVerdictStatus[String(g.status)] = g.n ?? 0
		}
		const byPipeline: Record<string, number> = {}
		for (const g of pipelineGroups) {
			byPipeline[String(g.ai_status)] = g.n ?? 0
		}
		const totalFlagged = byVerdictStatus.deleted ?? 0
		const totalClean = byVerdictStatus.clean ?? 0
		const totalError = byVerdictStatus.error ?? 0
		// Terminal: captured but deliberately never analysed, because the channel
		// is on the skip list. Never backlog, never a human's job.
		const totalSkipped = byPipeline.skipped ?? 0
		// AI user profiles. `total_voice_recordings` used to be counted here from
		// a second query against `voice_recordings` — a table with no writer
		// since the voice feature was removed, so the counter was structurally
		// pinned at 0 and the field was rendered nowhere.
		const profileCount = await this.db
			.select({ n: count() })
			.from(userProfilesTable)
		// Top channels by message count.
		//
		// One row per channel_id, named from its newest message. The previous
		// version selected every message's `channel_id` and `metadata` and
		// counted them here, which read the whole table (39.5k rows, ~1.7 KB of
		// JSON each) into the heap.
		//
		// It also grouped on (channel_id, raw channelName), which split one
		// channel into several rows carrying partial counts — four rows for one
		// channel on live data (23 / 250 / 94 / 7 messages). That was inherited
		// from the legacy SQL GROUP BY key during the port, not a product
		// requirement: a panel titled "top channels" showing the same channel
		// four times is a defect. The count below is the channel's real total,
		// and the name is the newest one it ever carried, matching
		// `getLeaderboards().problem_channels`.
		//
		// Counting per channel is a 10ms group-by; the name is one index lookup
		// per channel. Parsing the JSON of every row to recover the same names
		// cost 2.5s, so it is done per channel instead.
		const channelCountRows = await this.db
			.select({
				channel_id: messagesTable.channel_id,
				message_count: count(),
			})
			.from(messagesTable)
			.where(
				sql`${messagesTable.metadata} IS NOT NULL AND ${messagesTable.metadata} <> ''`,
			)
			.groupBy(messagesTable.channel_id)
		const topChannelIds = channelCountRows
			.sort((a, b) => Number(b.message_count) - Number(a.message_count))
			.slice(0, 10)
		const newestNames =
			topChannelIds.length === 0
				? []
				: await this.db
						.select({
							channel_id: messagesTable.channel_id,
							// Only rows that actually carry metadata can name a channel,
							// which is the same predicate the count above uses. Without
							// it, a channel whose newest message has NULL metadata would
							// fall back to its id even though older rows name it.
							metadata: sql<
								string | null
							>`(SELECT m2.metadata FROM messages m2 WHERE m2.channel_id = "messages"."channel_id" AND m2.metadata IS NOT NULL AND m2.metadata <> '' ORDER BY m2.created_at DESC LIMIT 1)`,
						})
						.from(messagesTable)
						.where(
							inArray(
								messagesTable.channel_id,
								topChannelIds.map((c) => c.channel_id),
							),
						)
						.groupBy(messagesTable.channel_id)
		const nameByChannel = new Map(
			newestNames.map((n) => [n.channel_id, readChannelName(n.metadata)]),
		)
		const topChannels = topChannelIds.map((c) => ({
			channel_id: c.channel_id,
			channel_name: nameByChannel.get(c.channel_id) ?? c.channel_id,
			message_count: Number(c.message_count),
		}))
		return {
			total_messages: totalMessages[0]?.n ?? 0,
			total_users: allUsers[0]?.n ?? 0,
			total_flagged: totalFlagged,
			total_clean: totalClean,
			total_error: totalError,
			// Pipeline states, hoisted to the top level so the dashboard can show
			// them without digging into moderation_overview.
			total_pending: byPipeline.pending ?? 0,
			total_claimed: byPipeline.claimed ?? 0,
			total_retry_wait: byPipeline.retry_wait ?? 0,
			total_dead: byPipeline.dead ?? 0,
			total_skipped: totalSkipped,
			total_profiles: profileCount[0]?.n ?? 0,
			today_messages: recent[0]?.n ?? 0,
			today_flagged: recentFlagged[0]?.n ?? 0,
			active_users_24h: recentUsers[0]?.n ?? 0,
			top_channels: topChannels.map((c) => ({
				channel_id: c.channel_id,
				channel_name: c.channel_name ? c.channel_name : null,
				message_count: c.message_count,
			})),
			// Queue health, using the real pipeline vocabulary. `processing` was
			// aliased to total_processing — a column the rewrite renamed, so it
			// resolved to undefined and always rendered 0 — and the states that
			// actually exist now (claimed, retry_wait, dead) were never surfaced at
			// all. `dead` is the one that matters: it is the only state needing a
			// human.
			moderation_overview: {
				pending: byPipeline.pending ?? 0,
				claimed: byPipeline.claimed ?? 0,
				retry_wait: byPipeline.retry_wait ?? 0,
				dead: byPipeline.dead ?? 0,
				skipped: totalSkipped,
				error: totalError,
			},
		}
	}
	async getActivity(days: number) {
		const sinceMs = BigInt(Date.now() - days * 86400000)
		const dayAgoMs = BigInt(Date.now() - 86400000)
		// Daily buckets (last N days). "flagged" is the verdict, joined in.
		//
		// `to_char(to_timestamp(created_at / 1000), 'YYYY-MM-DD')` bucketed in the
		// DATABASE timezone, not UTC -- see `localDay`. The rows are aggregated here
		// rather than in SQL because Prisma has no date-bucket expression, and the
		// active-user count needs a DISTINCT per bucket that groupBy cannot express
		// across a computed key.
		const dailyRows = await this.db
			.select({
				created_at: messagesTable.created_at,
				user_id: messagesTable.user_id,
				verdict_status: verdictsTable.status,
			})
			.from(messagesTable)
			.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
			.where(gte(messagesTable.created_at, Number(sinceMs)))
		const dailyBuckets = new Map<
			string,
			{
				messages: number
				flagged: number
				users: Set<string>
			}
		>()
		for (const r of dailyRows) {
			const day = localDay(r.created_at)
			const entry = dailyBuckets.get(day) ?? {
				messages: 0,
				flagged: 0,
				users: new Set<string>(),
			}
			entry.messages += 1
			if (r.verdict_status === "deleted") entry.flagged += 1
			entry.users.add(r.user_id)
			dailyBuckets.set(day, entry)
		}
		const daily = [...dailyBuckets.entries()]
			.map(([day, v]) => ({
				day,
				messages: v.messages,
				flagged: v.flagged,
				active_users: v.users.size,
			}))
			.sort((a, b) => a.day.localeCompare(b.day))
		// Hourly distribution (last 24h)
		const hourlyRows = await this.db
			.select({
				created_at: messagesTable.created_at,
				verdict_status: verdictsTable.status,
			})
			.from(messagesTable)
			.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
			.where(gte(messagesTable.created_at, Number(dayAgoMs)))
		const hourlyBuckets = new Map<
			number,
			{
				messages: number
				flagged: number
			}
		>()
		for (const r of hourlyRows) {
			const hour = localHour(r.created_at)
			const entry = hourlyBuckets.get(hour) ?? { messages: 0, flagged: 0 }
			entry.messages += 1
			if (r.verdict_status === "deleted") entry.flagged += 1
			hourlyBuckets.set(hour, entry)
		}
		const hourly = [...hourlyBuckets.entries()]
			.map(([hour, v]) => ({ hour, ...v }))
			.sort((a, b) => a.hour - b.hour)
		return {
			days,
			daily,
			hourly,
		}
	}
	/**
	 * Leaderboards: who the model deletes, who posts most, which channels carry
	 * it.
	 *
	 * Two grouped queries — one per member, one per channel — rather than one
	 * flat scan reduced in JS. The scan had to read every message row, and
	 * `messages.metadata` averages 1.7 KB of JSON, so the reduction was costing
	 * ~100 MB of heap per dashboard load and aborting the process.
	 *
	 * The channel name still cannot be resolved by a plain GROUP BY: it lives
	 * inside `messages.metadata`, and grouping on (channel_id, raw name) would
	 * split one channel into two rows — the split that `getStats().top_channels`
	 * reproduces on purpose (it mirrors the old SQL GROUP BY key exactly) and
	 * that a leaderboard must not inherit. `array_agg(... ORDER BY created_at
	 * DESC)[1]` picks the newest row's name without that split.
	 *
	 * Newest-first is part of the contract, not decoration: it is what makes the
	 * aggregated name the *current* one.
	 */
	async getLeaderboards(limit: number) {
		// Aggregated in SQL, one row per member and one row per channel.
		//
		// This used to select EVERY message row and reduce in JS. At 39.5k
		// messages that is ~100 MB of heap for one dashboard load, against a
		// V8 ceiling of ~560 MB — enough to abort the process, which is what
		// made `/ws` return 502 whenever the dashboard was open. The reduction
		// itself is unchanged; only where it runs moved.
		//
		// `array_agg(... ORDER BY created_at DESC)[1]` is the "newest name per
		// key" rule the JS reduction implemented with a strict `>`. Newest-first
		// is therefore still part of the contract.
		const [userRows, channelRows] = await Promise.all([
			this.db
				.select({
					user_id: messagesTable.user_id,
					username: sql<
						string | null
					>`(array_agg(${messagesTable.username} ORDER BY ${messagesTable.created_at} DESC))[1]`,
					total: count(),
					deleted: sql<number>`count(*) FILTER (WHERE ${verdictsTable.status} = 'deleted')`,
				})
				.from(messagesTable)
				.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
				.groupBy(messagesTable.user_id),
			this.db
				.select({
					channel_id: messagesTable.channel_id,
					// The newest row's metadata, fetched per channel rather than
					// aggregated over all 39.5k rows: `array_agg(metadata)` has to
					// materialise every 1.7 KB JSON blob and costs ~2s, while this
					// is 109 index lookups on `idx_messages_channel_created` (~40ms).
					metadata: sql<
						string | null
					>`(SELECT m2.metadata FROM messages m2 WHERE m2.channel_id = "messages"."channel_id" ORDER BY m2.created_at DESC LIMIT 1)`,
					total: count(),
					deleted: sql<number>`count(*) FILTER (WHERE ${verdictsTable.status} = 'deleted')`,
				})
				.from(messagesTable)
				.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
				.groupBy(messagesTable.channel_id),
		])
		return buildLeaderboards(userRows, channelRows, limit)
	}
	async getTopReactions(limit: number) {
		const cap = Math.min(Math.max(limit || 20, 1), 50)
		// Top messages by net reactions (adds minus removes), joined to message
		// content. `message_reactions.message_id` has no foreign key to messages,
		// so reactions are grouped on their own and the messages are fetched
		// afterwards by id.
		const reactionRows = await this.db
			.select({
				message_id: reactionsTable.message_id,
				reaction_type: reactionsTable.reaction_type,
			})
			.from(reactionsTable)
		const netByMessage = new Map<string, number>()
		for (const r of reactionRows) {
			netByMessage.set(
				r.message_id,
				(netByMessage.get(r.message_id) ?? 0) +
					(r.reaction_type === "add"
						? 1
						: r.reaction_type === "remove"
							? -1
							: 0),
			)
		}
		const ranked = [...netByMessage.entries()]
			.filter(([, net]) => net > 0)
			.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
			.slice(0, cap)
		if (ranked.length === 0) return []
		const ids = ranked.map(([id]) => id)
		const messages = await this.db
			.select({
				id: messagesTable.id,
				content: messagesTable.content,
				username: messagesTable.username,
				channel_id: messagesTable.channel_id,
				created_at: messagesTable.created_at,
				metadata: messagesTable.metadata,
			})
			.from(messagesTable)
			.where(inArray(messagesTable.id, ids))
		const messageById = new Map(messages.map((m) => [m.id, m]))
		// The old query was an INNER JOIN on messages, so reactions pointing at a
		// message row that no longer exists were dropped, not rendered blank.
		const live = ranked.filter(([id]) => messageById.has(id))
		const liveIds = live.map(([id]) => id)
		// Top emoji per message (adds only) for the breakdown
		const emojiRows = await this.db
			.select({
				message_id: reactionsTable.message_id,
				emoji: reactionsTable.emoji,
			})
			.from(reactionsTable)
			.where(
				and(
					eq(reactionsTable.reaction_type, "add"),
					inArray(reactionsTable.message_id, liveIds),
				),
			)
		const emojiByMessage = new Map<
			string,
			{
				emoji: string
				count: number
			}[]
		>()
		for (const e of emojiRows) {
			const list = emojiByMessage.get(e.message_id) ?? []
			const hit = list.find((x) => x.emoji === e.emoji)
			if (hit) hit.count += 1
			else list.push({ emoji: e.emoji, count: 1 })
			emojiByMessage.set(e.message_id, list)
		}
		for (const list of emojiByMessage.values()) {
			list.sort((a, b) => b.count - a.count)
		}
		return live.map(([id, net]) => {
			const m = messageById.get(id)
			return {
				message_id: id,
				content: m?.content ?? "",
				username: m?.username ?? null,
				channel_id: m?.channel_id ?? "",
				channel_name: m ? (readChannelName(m.metadata) ?? m.channel_id) : null,
				created_at: m ? Number(m.created_at) : null,
				reaction_count: net,
				top_emojis: (emojiByMessage.get(id) ?? []).slice(0, 3),
			}
		})
	}
	/**
	 * Insights: categories, confidence, enforcement follow-through, edits, the
	 * media archive, and pipeline freshness.
	 *
	 * Four reads in parallel, each one already at the granularity its reduction
	 * needs — the alternative (a GROUP BY per panel) cannot express any of these
	 * shapes without a cast: `verdicts.categories` is an array to unnest, the
	 * confidence histogram is a computed bucket, and "newest username per member"
	 * is not an aggregate.
	 *
	 * The verdict scan feeds FOUR panels (categories, confidence, enforcement,
	 * last verdict time) so it is paid for once. It reads `confidence` and
	 * `categories` for every verdict — bounded by messages judged, not by
	 * messages captured, and the worker only ever writes one verdict per message.
	 */
	async getInsights(limit: number) {
		const cap = Math.min(Math.max(limit || 8, 1), 25)
		const [verdictRows, editRows, mediaRows, messageAgg] = await Promise.all([
			this.db
				.select({
					status: verdictsTable.status,
					confidence: verdictsTable.confidence,
					categories: verdictsTable.categories,
					auto_delete_state: verdictsTable.auto_delete_state,
					updated_at: verdictsTable.updated_at,
				})
				.from(verdictsTable),
			// Newest-first is part of the contract, not decoration: the reduction
			// keeps the newest name per member with a strict `>`, so equal
			// timestamps resolve to whichever row came back first — and
			// newest-first is what makes that the current name.
			this.db
				.select({
					message_id: messageEditsTable.message_id,
					edited_at: messageEditsTable.edited_at,
					user_id: messagesTable.user_id,
					username: messagesTable.username,
					created_at: messagesTable.created_at,
				})
				.from(messageEditsTable)
				// LEFT JOIN, not INNER: retention purges `messages` and
				// `message_edits` has no foreign key, so an edit can outlive its
				// message. An INNER JOIN would silently shrink the edit total the
				// Edits tab reports.
				.leftJoin(
					messagesTable,
					eq(messagesTable.id, messageEditsTable.message_id),
				)
				.orderBy(desc(messagesTable.created_at)),
			this.db
				.select({
					status: attachmentsTable.upload_status,
					n: count(),
					// `size` is integer but SUM() widens to bigint, which pg hands
					// back as a string; `buildMediaArchive` coerces.
					bytes: sql<number>`coalesce(sum(${attachmentsTable.size}), 0)`,
				})
				.from(attachmentsTable)
				.groupBy(attachmentsTable.upload_status),
			// Freshness in one pass over `messages`. Three aggregates, because
			// three different rows carry the three timestamps: the newest message,
			// the newest deletion, and the OLDEST still-waiting message. `FILTER`
			// keeps the third out of a second query.
			this.db
				.select({
					last_message_at: sql<number | null>`max(${messagesTable.created_at})`,
					last_deletion_at: sql<
						number | null
					>`max(${messagesTable.deleted_at})`,
					oldest_waiting_at: sql<
						number | null
					>`min(${messagesTable.created_at}) FILTER (WHERE ${messagesTable.ai_status} IN ('pending', 'retry_wait'))`,
				})
				.from(messagesTable),
		])
		return buildInsights(
			{
				verdicts: verdictRows.map((v) => ({
					status: String(v.status),
					confidence: Number(v.confidence),
					categories: v.categories ?? [],
					auto_delete_state: v.auto_delete_state,
					updated_at: Number(v.updated_at),
				})),
				edits: editRows,
				media: mediaRows.map((m) => ({
					status: String(m.status),
					count: m.n,
					bytes: Number(m.bytes),
				})),
				messages: messageAgg[0] ?? {
					last_message_at: null,
					last_deletion_at: null,
					oldest_waiting_at: null,
				},
			},
			cap,
		)
	}
	async getTopReactors(limit: number) {
		const cap = Math.min(Math.max(limit || 20, 1), 50)
		// Top users by net reactions given (adds minus removes). The distinct
		// counts (messages, emojis) cannot be expressed through Prisma's groupBy,
		// so this is a fetch and reduce. Grouping is by (user_id, username): a user
		// whose name changed appears twice.
		const rows = await this.db
			.select({
				user_id: reactionsTable.user_id,
				username: reactionsTable.username,
				message_id: reactionsTable.message_id,
				emoji: reactionsTable.emoji,
				reaction_type: reactionsTable.reaction_type,
			})
			.from(reactionsTable)
		interface ReactorAgg {
			user_id: string
			username: string
			net_count: number
			adds_count: number
			messages: Set<string>
			emojis: Set<string>
		}
		const byReactor = new Map<string, ReactorAgg>()
		for (const r of rows) {
			const key = `${r.user_id}\u0000${r.username}`
			const entry = byReactor.get(key) ?? {
				user_id: r.user_id,
				username: r.username,
				net_count: 0,
				adds_count: 0,
				messages: new Set<string>(),
				emojis: new Set<string>(),
			}
			if (r.reaction_type === "add") {
				entry.net_count += 1
				entry.adds_count += 1
			} else if (r.reaction_type === "remove") {
				entry.net_count -= 1
			}
			entry.messages.add(r.message_id)
			entry.emojis.add(r.emoji)
			byReactor.set(key, entry)
		}
		return [...byReactor.values()]
			.sort(
				(a, b) =>
					b.net_count - a.net_count ||
					a.user_id.localeCompare(b.user_id) ||
					a.username.localeCompare(b.username),
			)
			.slice(0, cap)
			.map((r) => ({
				user_id: r.user_id,
				username: r.username || "unknown",
				net_count: r.net_count,
				adds_count: r.adds_count,
				messages_reacted: r.messages.size,
				emojis_used: r.emojis.size,
			}))
	}
}

// Service

const logger = createChildLogger("dashboard.service")

export class DashboardService {
	constructor(private readonly repository: DashboardRepository) {}
	async getStats() {
		logger.debug("Fetching dashboard stats")
		return this.repository.getStats()
	}
	async getActivity(days: number) {
		logger.debug({ days }, "Fetching dashboard activity")
		return this.repository.getActivity(days)
	}
	async getLeaderboards(limit: number) {
		logger.debug({ limit }, "Fetching dashboard leaderboards")
		return this.repository.getLeaderboards(limit)
	}
	async getTopReactions(limit: number) {
		logger.debug({ limit }, "Fetching top reactions")
		return this.repository.getTopReactions(limit)
	}
	async getTopReactors(limit: number) {
		logger.debug({ limit }, "Fetching top reactors")
		return this.repository.getTopReactors(limit)
	}
	async getInsights(limit: number) {
		logger.debug({ limit }, "Fetching dashboard insights")
		return this.repository.getInsights(limit)
	}
}

// RPC procedures

export function createDashboardRouter(dashboardService: DashboardService) {
	return {
		stats: os.handler(() => dashboardService.getStats()),
		activity: os
			.input(
				z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }),
			)
			.handler(({ input }) => dashboardService.getActivity(input.days)),
		leaderboards: os
			.input(limitInput(8))
			.handler(({ input }) => dashboardService.getLeaderboards(input.limit)),
		reactions: os
			.input(limitInput(20))
			.handler(({ input }) => dashboardService.getTopReactions(input.limit)),
		reactors: os
			.input(limitInput(20))
			.handler(({ input }) => dashboardService.getTopReactors(input.limit)),
		// Everything the panels above cannot express: what the model acts on,
		// how sure it is, whether enforcement followed through, plus edits,
		// media and pipeline freshness.
		insights: os
			.input(limitInput(8))
			.handler(({ input }) => dashboardService.getInsights(input.limit)),
	}
}

// Plugin registration

export const dashboardPlugin = definePlugin({
	createService: ({ db }) => new DashboardService(new DashboardRepository(db)),
	createRouter: createDashboardRouter,
})
