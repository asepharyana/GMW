/** ai-moderation verdict notifier: tells the dashboard a verdict landed. */

import { sql } from "drizzle-orm"
import type { MessageRecord } from "../../core/contracts/moderation-types.js"
import { getDatabase } from "../../core/database/drizzle.js"
import type { EventBroadcaster } from "../../core/events/eventBroadcaster.js"
import { createChildLogger } from "../../core/logger/index.js"

const verdictNotifierLogger = createChildLogger("verdict-notifier")

/** How often to look for verdicts the dashboard has not been told about. */
const verdictNotifierPOLL_INTERVAL_MS = 3000

/** Never publish more than this per tick, so a backlog cannot stall capture. */
const verdictNotifierBATCH_LIMIT = 50

interface VerdictRow {
	message_id: string
	status: string
	reason: string | null
	score: number | null
	confidence: number | null
	flags: string[] | null
	categories: string[] | null
	analysis: string | null
	duration_ms: number | null
	model: string | null
	policy_version: string | null
	guild_id: string
	channel_id: string
	thread_id: string | null
	user_id: string
	username: string | null
	avatar_url: string | null
	content: string | null
	edited_content: string | null
	metadata: string | null
	created_at: string
	/** Epoch millis of the last write to this verdict. The cursor. */
	updated_at: string
}

/**
 * Verdicts written since the last tick, as a (updated_at, message_id) cursor.
 *
 * `updated_at` is the cursor, not `created_at`: a re-analysis updates an
 * existing row in place (ON CONFLICT DO UPDATE), and its `created_at` is the
 * original judgement's time, so a cursor on `created_at` would miss every
 * re-analysis.
 *
 * The comparison is STRICTLY greater and carries a message_id tiebreak. An
 * inclusive `>=` on `updated_at` alone re-selects the newest row on every
 * single tick — measured in production, one verdict was republished 4x in
 * 40 seconds — and message_id alone cannot order rows that share a
 * millisecond. The pair is a total order, so each verdict is published once.
 */
async function fetchUnnotified(
	sinceMs: number,
	sinceId: string,
): Promise<VerdictRow[]> {
	const db = getDatabase()
	// Raw SQL because the projection joins `messages` and reads the marker
	// columns the query-builder does not express as a tuple comparison. The
	// values are bound parameters, never interpolated. (`verdicts` IS in the
	// Drizzle schema — `schema.ts` — so a plain `select` is available when a
	// caller does not need the join or the `(updated_at, message_id)` cursor.)
	const res = await db.execute(sql`
    SELECT v.message_id, v.status, v.reason, v.score, v.confidence,
           v.flags, v.categories, v.analysis,
           v.duration_ms, v.model, v.policy_version, v.updated_at,
           m.guild_id, m.channel_id, m.thread_id, m.user_id, m.username,
           m.avatar_url, m.content, m.edited_content, m.metadata,
           m.created_at
      FROM verdicts v
      JOIN messages m ON m.id = v.message_id
     WHERE (v.updated_at, v.message_id) > (${sinceMs}, ${sinceId})
     ORDER BY v.updated_at ASC, v.message_id ASC
     LIMIT ${verdictNotifierBATCH_LIMIT}
  `)
	const rows = Array.isArray(res)
		? (res as unknown as VerdictRow[])
		: ((
				res as unknown as {
					rows: VerdictRow[]
				}
			).rows ?? [])
	return rows
}

/**
 * Build the event payload the frontend's `message_analyzed` handler expects.
 *
 * It replaces the whole row, so every field the message card renders has to be
 * present: dropping `username` or `content` would blank the card the moment a
 * verdict arrived.
 */
function toMessageRecord(
	row: VerdictRow,
	durationMs: number | null,
): MessageRecord {
	return {
		id: row.message_id,
		guild_id: row.guild_id,
		channel_id: row.channel_id,
		thread_id: row.thread_id,
		user_id: row.user_id,
		username: row.username ?? "",
		avatar_url: row.avatar_url,
		content: row.content ?? "",
		edited_content: row.edited_content,
		created_at: Number(row.created_at),
		edited_at: null,
		deleted_at: null,
		type: "text",
		is_reply: null,
		is_forward: null,
		is_crosspost: null,
		reference_message_id: null,
		reference_channel_id: null,
		reference_guild_id: null,
		metadata: row.metadata,
		// The QUEUE state, which is what the worker sets: 'analyzed' means the
		// worker is finished, and says nothing about the outcome.
		ai_status: "analyzed",
		// The JUDGEMENT, from `verdicts`. These are the fields the badge reads;
		// without them the frontend falls back to the queue state and, for an
		// analyzed message, renders "unjudged".
		verdict_status: row.status as MessageRecord["verdict_status"],
		verdict_reason: row.reason,
		verdict_score: row.score,
		verdict_confidence: row.confidence,
		verdict_flags: row.flags,
		verdict_categories: row.categories,
		verdict_analysis: row.analysis,
		verdict_model: row.model,
		verdict_policy_version: row.policy_version,
		// The worker writes the verdict duration on the `verdicts` row, and the
		// badge appends it to the label. It used to read
		// `messages.ai_analysis_duration_ms`, which the worker never writes, so
		// the duration was always missing from the live badge.
		ai_analysis_duration_ms: durationMs,
	} as MessageRecord
}

let verdictNotifierTimer: ReturnType<typeof setInterval> | null = null

let broadcaster: EventBroadcaster | undefined

let verdictNotifierRunning = false

let verdictNotifierInFlight: Promise<void> | undefined

/**
 * Start high enough to catch everything written while this process was down,
 * but not so high that the backlog floods the browser on a restart.
 */
let cursorSince = Date.now() - 60000

/** Tiebreak for rows sharing cursorSince's millisecond. Empty string sorts
 *  first, so the first tick replays that millisecond and then moves on. */
let cursorId = ""

async function verdictNotifierTick(): Promise<void> {
	if (verdictNotifierRunning) return
	verdictNotifierRunning = true
	try {
		const rows = await fetchUnnotified(cursorSince, cursorId)
		if (rows.length === 0) return
		for (const row of rows) {
			// Advance the cursor per row, not per batch: if publishing throws
			// halfway, the next tick resumes from the last row actually sent
			// rather than replaying or skipping the whole batch.
			const updatedAt = Number(row.updated_at)
			if (Number.isFinite(updatedAt) && updatedAt >= cursorSince) {
				cursorSince = updatedAt
				cursorId = row.message_id
			}
			try {
				await broadcaster?.messageAnalyzed(
					toMessageRecord(row, row.duration_ms),
				)
			} catch (error) {
				// One bad verdict must not stall the rest, and must not wedge the
				// cursor — leave it where it is so the next tick retries this row.
				verdictNotifierLogger.warn(
					{
						messageId: row.message_id,
						error: error instanceof Error ? error.message : String(error),
					},
					"Failed to publish message_analyzed",
				)
			}
		}
		verdictNotifierLogger.debug(
			{ count: rows.length },
			"published verdict updates",
		)
	} catch (error) {
		verdictNotifierLogger.error(
			{ error: error instanceof Error ? error.message : String(error) },
			"verdict notifier tick failed",
		)
	} finally {
		verdictNotifierRunning = false
	}
}

export function startVerdictNotifier(broadcasterArg: EventBroadcaster): void {
	if (verdictNotifierTimer) return
	broadcaster = broadcasterArg
	verdictNotifierLogger.info(
		{
			intervalMs: verdictNotifierPOLL_INTERVAL_MS,
			batch: verdictNotifierBATCH_LIMIT,
		},
		"Starting verdict notifier",
	)
	verdictNotifierTimer = setInterval(() => {
		if (!verdictNotifierRunning) verdictNotifierInFlight = verdictNotifierTick()
	}, verdictNotifierPOLL_INTERVAL_MS)
	// Do not hold the event loop open on shutdown.
	verdictNotifierTimer.unref?.()
}

/** Stop polling and drain the current batch before its dependencies close. */
export async function stopVerdictNotifier(): Promise<void> {
	if (verdictNotifierTimer) clearInterval(verdictNotifierTimer)
	verdictNotifierTimer = null
	await verdictNotifierInFlight
	verdictNotifierInFlight = undefined
	broadcaster = undefined
}
