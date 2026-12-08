/** ai-moderation worker failure: requeue with backoff, or park for automatic recovery. */

import { createChildLogger } from "../../core/logger/index.js"
import { logMessageRequeued, logParked, traceId } from "./tracing.js"

const workerLog = createChildLogger("ai-moderation")

import type { ClaimedMessage } from "./worker-config.js"
import type { ModerationWorker } from "./worker-context.js"

export async function handleLlmFailure(
	ctx: ModerationWorker,
	messages: ClaimedMessage[],
	error: unknown,
): Promise<void> {
	if (messages.length === 0) return
	const detail = error instanceof Error ? error.message : String(error)
	// Every id in the failed batch, so the operator can grep any ONE of them and
	// find the model call that killed it. This is the line that makes a stuck
	// message traceable back to a single bad API response.
	workerLog.warn(
		{
			workerId: ctx.workerId,
			trace: traceId(messages[0].id),
			stage: "llm-failed",
			count: messages.length,
			ids: messages.map((m) => traceId(m.id)),
			attempts: messages.map((m) => m.attempts),
			err: detail,
		},
		"LLM batch failed; rescheduling with backoff",
	)
	// The raw text is the whole diagnosis for a parse failure ("no results
	// array", "unexpected token <"), and it is invisible at info level.
	workerLog.debug(
		{ trace: traceId(messages[0].id), stage: "llm-failed-raw", err: detail },
		"failure detail for the failed batch",
	)
	const messageIds = messages.map((m) => m.id)
	const { rows } = await ctx.pool.query<{
		id: string
		attempts: number
		ai_status: string
	}>(
		`UPDATE messages
          SET ai_status = CASE
                WHEN deleted_at IS NOT NULL THEN 'skipped'
                WHEN attempts >= $3 THEN 'dead'
                ELSE 'retry_wait'
              END,
              ready_for_work_at =
                (extract(epoch from now())*1000)::bigint
                + (CASE WHEN attempts >= $3 THEN 900000 ELSE LEAST(900000, $4::bigint * (1::bigint << LEAST(GREATEST(attempts - 1, 0), 20))) END),
              worker_id = NULL,
              lease_until = NULL
        WHERE id = ANY($1::text[]) AND ai_status = 'claimed' AND worker_id = $2
        RETURNING id, attempts, ai_status`,
		[
			messageIds,
			ctx.workerId,
			ctx.config.maxAttempts,
			ctx.config.retryBackoffBaseMs,
		],
	)
	const attemptsById = new Map(rows.map((r) => [r.id, r.attempts]))
	// A message deleted while this batch was in flight is NOT retried: see
	// the note in `persist`. It leaves the queue in the terminal `skipped`
	// state instead of parking in a `retry_wait` row nothing can claim.
	const statusById = new Map(rows.map((r) => [r.id, r.ai_status]))
	const attemptRowsSql: string[] = []
	const attemptValues: unknown[] = []
	let ap = 1
	for (const msg of messages) {
		// A row that left the queue because it was deleted did not fail at the
		// LLM, so writing `llm_error` / `llm_unavailable` for it would put a
		// cause in the attempt ledger that is not what happened.
		if (statusById.get(msg.id) === "skipped") continue
		const attempts = attemptsById.get(msg.id) ?? msg.attempts
		attemptRowsSql.push(
			`($${ap++}, $${ap++}, $${ap++}, 'llm_error', 'llm_unavailable', $${ap++}, $${ap++})`,
		)
		attemptValues.push(
			msg.id,
			ctx.workerId,
			attempts,
			detail.slice(0, 2000),
			ctx.llm.modelLabel ?? null,
		)
	}
	if (attemptRowsSql.length > 0) {
		await ctx.pool.query(
			`INSERT INTO analysis_attempts
           (message_id, worker_id, attempt, outcome, error_code, error_message, model)
         VALUES ${attemptRowsSql.join(", ")}`,
			attemptValues,
		)
	}
	for (const msg of messages) {
		const attempts = attemptsById.get(msg.id) ?? msg.attempts
		if (statusById.get(msg.id) === "skipped") {
			ctx.stats.skipped += 1
			workerLog.debug(
				{ trace: traceId(msg.id), messageId: msg.id, stage: "dequeued" },
				"message was deleted mid-batch — left the queue instead of retrying",
			)
			continue
		}
		const isDead = attempts >= ctx.config.maxAttempts
		if (isDead) {
			ctx.stats.dead += 1
			logParked({
				trace: traceId(msg.id),
				messageId: msg.id,
				attempts,
				reason: detail.slice(0, 200),
				createdAt: msg.createdAt,
			})
		} else {
			ctx.stats.retried += 1
			// Per-message, because "why is this one message still queued?" is the
			// question that gets asked, and it is unanswerable from a batch line.
			logMessageRequeued({
				trace: traceId(msg.id),
				messageId: msg.id,
				reason: "llm_failure",
				detail: detail.slice(0, 200),
				attempts,
				createdAt: msg.createdAt,
			})
		}
	}
}
/** Poll until stopped. Reclaims expired leases on the way past. */
