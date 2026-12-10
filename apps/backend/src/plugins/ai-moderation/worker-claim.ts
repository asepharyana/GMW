/** ai-moderation worker claim: pull the next batch and stamp this worker's lease. */

import { sql } from "drizzle-orm"
import { createChildLogger } from "../../core/logger/index.js"
import { logClaimed, logMessageRequeued, traceId } from "./tracing.js"
import type { ClaimedMessage } from "./worker-config.js"
import type { ModerationWorker } from "./worker-context.js"

const workerLog = createChildLogger("ai-moderation")

export async function claim(ctx: ModerationWorker): Promise<ClaimedMessage[]> {
	// Recover cooled-down failures automatically, including error verdicts written
	// by older releases. Lock a bounded batch so concurrent workers cannot race.
	//
	// TWO ARMS, NOT ONE OR. The single-predicate version
	//
	//     WHERE deleted_at IS NULL AND (ai_status='dead' AND due OR ai_status='analyzed' AND EXISTS(...))
	//
	// could not be answered by any index: the EXISTS arm is not keyed on
	// `messages` at all, so the planner had to Seq Scan every row and evaluate
	// the OR per row. Measured on production (46,171 messages): 23.8 ms with
	// 46,171 rows removed by filter, run 65,591 times in the observed window —
	// 2,364 s of database time, the single most expensive statement in the
	// system, for a query that almost always returns nothing.
	//
	// Splitting it into one bounded subquery per arm lets each be driven by an
	// index: the `dead` arm by `idx_messages_ai_status_created`, the error arm
	// by `idx_verdicts_status_created` joined back through `messages_pkey`.
	// Measured: 0.11 ms on the same data, and — the property that matters — the
	// cost now scales with the number of FAILED messages, not with the number
	// of successfully analysed ones, which is what grows forever.
	//
	// Each arm is bounded by $1 and the union is bounded again by $1, so the
	// statement still returns at most one batch. `ORDER BY` is re-applied over
	// the union: the per-arm LIMIT picks WHICH rows are candidates (each arm
	// takes its own earliest), and the outer sort makes the batch the globally
	// earliest $1 of them. Without the outer sort a batch of 25 could return
	// the 25 earliest `dead` rows even when an older error row was eligible.
	//
	// Verified against production semantics before shipping: with 7 seeded rows
	// the LIMIT-2 call returned exactly 2 in ready_for_work_at order, a deleted
	// `dead` row stayed out, an error verdict inside the 15-minute cooldown
	// stayed out, and a future `ready_for_work_at` stayed out; the next call
	// picked up the remaining two.
	await ctx.pool.query(
		`WITH dead_rows AS (
		  SELECT m.id, m.ready_for_work_at FROM messages m
		  WHERE m.ai_status = 'dead'
		    AND m.deleted_at IS NULL
		    AND m.ready_for_work_at <= (extract(epoch from now())*1000)::bigint
		  ORDER BY m.ready_for_work_at, m.id
		  LIMIT $1
		  FOR UPDATE OF m SKIP LOCKED
		), err_rows AS (
		  SELECT m.id, m.ready_for_work_at FROM verdicts v
		  JOIN messages m ON m.id = v.message_id
		  WHERE v.status = 'error'
		    AND v.updated_at <= (extract(epoch from now())*1000)::bigint - 900000
		    AND m.ai_status = 'analyzed'
		    AND m.deleted_at IS NULL
		  ORDER BY m.ready_for_work_at, m.id
		  LIMIT $1
		  FOR UPDATE OF m SKIP LOCKED
		), recoverable AS (
		  SELECT id, ready_for_work_at FROM dead_rows
		  UNION ALL
		  SELECT id, ready_for_work_at FROM err_rows
		)
		UPDATE messages m SET ai_status = 'retry_wait', worker_id = NULL, lease_until = NULL,
		  ready_for_work_at = (extract(epoch from now())*1000)::bigint
		FROM (SELECT id FROM recoverable ORDER BY ready_for_work_at, id LIMIT $1) r
		WHERE m.id = r.id`,
		[ctx.config.claimBatchSize],
	)
	// `has_media` comes from the attachments table, NOT from inspecting
	// message content. v1 inferred media by regexing the text
	// (analysisLanes.ts:17 called hasMediaContent(message) with no attachments
	// argument at all), which is why lane assignment disagreed with the
	// orchestrator and media landed in the text lane.
	// `attempts` MUST come from the function's own RETURNING row, not from a
	// re-read of `messages`. Inside that one statement the join sees the
	// pre-UPDATE snapshot, so `m.attempts` is always one behind — the
	// increment claim_messages() performs is only visible to a later
	// statement. Reading it from `c` gives the post-increment value.
	const { rows: claimed } = await ctx.pool.query<ClaimedMessage>(
		`SELECT m.id,
              m.guild_id      AS "guildId",
              m.channel_id    AS "channelId",
              m.thread_id     AS "threadId",
              m.user_id       AS "authorId",
              COALESCE(m.edited_content, m.content) AS content,
              m.edited_at AS "editedAt",
              m.created_at    AS "createdAt",
              m.username      AS "username",
              m.metadata      AS metadata,
              c.attempts::int AS "attempts",
              (a.n IS NOT NULL) AS "hasMedia",
              (m.metadata::jsonb -> 'channel' ->> 'nsfw')::boolean AS "channelIsNsfw"
         FROM claim_messages($1, $2, $3) AS c
         JOIN messages m ON m.id = c.id
         LEFT JOIN LATERAL (
              SELECT 1 AS n FROM attachments a WHERE a.message_id = m.id LIMIT 1
         ) a ON true`,
		[ctx.workerId, ctx.config.claimBatchSize, ctx.config.leaseMs],
	)
	if (claimed.length > 0) logClaimed(ctx.workerId, claimed)
	// Never analyse or moderate inside a channel Discord marks NSFW.
	//
	// The flag comes from the channel object itself, captured at message
	// time and persisted in messages.metadata -> channel -> nsfw, so this
	// tracks whatever an admin sets in the Discord UI. No hardcoded id
	// list: production shows 4 flagged channels and 6 safe ones, and the
	// set changes whenever an admin edits a channel.
	//
	// The comment below used to say these rows are "released straight back to
	// pending". They are not — they go to the terminal `skipped` state, as the
	// skip-list branch below already documents. NSFW is a POLL in spirit (an
	// admin may untick the channel later) but a poll must not consume the
	// retry budget, or a message in a flagged channel climbs to `dead` while
	// never having been analysed.
	const inNsfw = claimed.filter((r) => r.channelIsNsfw === true)
	let rows = claimed
	if (inNsfw.length > 0) {
		const safe = claimed.filter((r) => r.channelIsNsfw !== true)
		await ctx.pool.query(
			`UPDATE messages
            SET ai_status = 'skipped',
                worker_id = NULL,
                lease_until = NULL
          WHERE id = ANY($1)`,
			[inNsfw.map((r) => r.id)],
		)
		workerLog.debug(
			{ skipped: inNsfw.length, kept: safe.length },
			"skipped NSFW channel messages — never analysed",
		)
		// `safe` still needs the skip-list pass below, so fall through rather
		// than returning here.
		rows = safe
	}
	// A channel or thread on the skip list is never analysed, and — unlike
	// NSFW — never re-offered. NSFW is a poll, because an admin can toggle the
	// channel at any time and the rule should follow them; the skip list is a
	// decision that does not change on its own, so a re-claim loop is pure
	// waste: 12 claims an hour per message forever, `attempts` climbing past
	// the cap so the row eventually parks as `dead` — reported as a
	// human-needing-a-look message that was in fact never broken — and a
	// backlog gauge that never drains.
	//
	// So it goes to the terminal `skipped` state (migration 0023): no verdict
	// (nothing was judged, so nothing to delete), no retry budget consumed,
	// and `claim_messages` never selects it again.
	//
	// `messages.channel_id` holds the PARENT id for a thread, so the channel
	// list covers threads under an exempt channel for free — the same rule
	// EXCLUDED_CHANNEL_IDS applies at capture time. A single exempt THREAD
	// cannot be expressed that way, which is what skipThreadIds is for.
	const skipChannels = new Set(ctx.config.skipChannelIds ?? [])
	const skipThreads = new Set(ctx.config.skipThreadIds ?? [])
	const skipUsers = new Set(ctx.config.skipUserIds ?? [])
	const skipReason = (r: ClaimedMessage): string | null => {
		if (skipChannels.has(r.channelId)) {
			return `channel ${r.channelId} is on AI_SKIP_ANALYSIS_CHANNEL_IDS`
		}
		if (r.threadId && skipThreads.has(r.threadId)) {
			return `thread ${r.threadId} is on AI_SKIP_ANALYSIS_THREAD_IDS`
		}
		if (skipUsers.has(r.authorId)) {
			return `user ${r.authorId} is on AI_SKIP_ANALYSIS_USER_IDS`
		}
		return null
	}
	const inSkipped = rows.filter((r) => skipReason(r) !== null)
	if (inSkipped.length > 0) {
		const keep = rows.filter((r) => skipReason(r) === null)
		await ctx.pool.query(
			`UPDATE messages
            SET ai_status = 'skipped',
                worker_id = NULL,
                lease_until = NULL
          WHERE id = ANY($1)`,
			[inSkipped.map((r) => r.id)],
		)
		ctx.stats.skipped += inSkipped.length
		workerLog.info(
			{
				skipped: inSkipped.length,
				kept: keep.length,
				channels: [...skipChannels],
				threads: [...skipThreads],
				users: [...skipUsers],
			},
			"channel, thread or user is on the skip list — captured, never analysed",
		)
		for (const m of inSkipped) {
			logMessageRequeued({
				trace: traceId(m.id),
				messageId: m.id,
				// Not a requeue: the terminal reason, kept on the same event so one
				// grep on the trace id explains the message's whole life.
				reason: "skipped_by_config",
				detail: skipReason(m) ?? "",
				attempts: m.attempts,
				createdAt: m.createdAt,
			})
		}
		rows = keep
	}
	if (rows.length === 0) {
		// Everything in this batch was released. Returning false is what makes
		// the poll loop take its idle sleep — otherwise a batch of nothing but
		// skips would report "did work" and spin at full speed.
		return []
	}
	return rows
}
/** Build the prompt, call the model, parse. Throws only on transport failure. */
/**
 * Describe each attached image/sticker/video with the vision model.
 *
 * The moderation LLM needs a text description of what the media
 * contains before it can decide whether the message violates
 * server policy. Without this, image-only messages have no evidence
 * to judge and default to clean. This runs the vision model once
 * per message with attachments and returns the description text
 * that the moderation prompt inserts before the message body.
 *
 * Failures here are non-fatal: the message still gets analyzed on
 * its text, and the missing description is noted in the trace.
 */
