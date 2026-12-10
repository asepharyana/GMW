/** ai-moderation worker persistence: write the verdicts a batch produced. */

import type { PoolClient } from "pg"
import { createChildLogger } from "../../core/logger/index.js"
import type { ParseBatchResult, ParsedVerdict } from "./parser.js"
import { logMessageRequeued, logVerdictWritten, traceId } from "./tracing.js"

const workerLog = createChildLogger("ai-moderation")

import type { ClaimedMessage } from "./worker-config.js"
import type { ModerationWorker } from "./worker-context.js"

export async function persist(
	ctx: ModerationWorker,
	messages: ClaimedMessage[],
	result: ParseBatchResult,
	llmMs: number,
): Promise<void> {
	const byId = new Map(messages.map((m) => [m.id, m]))
	const client: PoolClient = await ctx.pool.connect()
	try {
		await client.query("BEGIN")
		const { rows: current } = await client.query<{
			id: string
			ai_status: string
			worker_id: string | null
			content: string
			metadata: string | null
			edited_at: string | null
			deleted_at: string | null
		}>(
			`SELECT id, ai_status, worker_id, COALESCE(edited_content, content) AS content,
			metadata, edited_at, deleted_at FROM messages WHERE id = ANY($1::text[])
			ORDER BY id FOR UPDATE`,
			[messages.map((message) => message.id)],
		)
		const validIds = new Set(
			current
				.filter((row) => {
					const snapshot = byId.get(row.id)
					return (
						snapshot &&
						row.ai_status === "claimed" &&
						row.worker_id === ctx.workerId &&
						row.deleted_at == null &&
						row.content === snapshot.content &&
						(row.metadata ?? null) === (snapshot.metadata ?? null) &&
						String(row.edited_at ?? "") === String(snapshot.editedAt ?? "")
					)
				})
				.map((row) => row.id),
		)
		const stale = messages
			.filter((message) => !validIds.has(message.id))
			.map((message) => message.id)
		if (stale.length > 0) {
			// Release only our own obsolete claims. Never alter a peer's newer work.
			await client.query(
				`UPDATE messages SET
				ai_status = CASE WHEN deleted_at IS NOT NULL THEN 'skipped' ELSE 'pending' END,
				worker_id = NULL, lease_until = NULL, ready_for_work_at = 0
				WHERE id = ANY($1::text[]) AND worker_id = $2
				AND ai_status IN ('pending', 'claimed', 'skipped')`,
				[stale, ctx.workerId],
			)
			workerLog.info(
				{ ids: stale, workerId: ctx.workerId },
				"discarded obsolete analysis; valid siblings will still commit",
			)
		}
		const missing = result.missing.filter((id) => validIds.has(id))
		const validVerdicts: Array<{
			msg: ClaimedMessage
			v: ParsedVerdict
		}> = []
		for (const v of result.verdicts) {
			const msg = byId.get(v.messageId)
			if (!msg || !validIds.has(v.messageId)) continue
			validVerdicts.push({ msg, v })
		}
		if (validVerdicts.length > 0) {
			await writeVerdictsBatch(ctx, client, validVerdicts, llmMs)
		}
		// Messages the model never mentioned stay queued — they are not judged.
		// Their lease is released so another attempt can pick them up.
		//
		// Omitted messages follow the same backoff and recovery cooldown as
		// transport failures, so poison inputs cannot cause a tight retry loop.
		if (missing.length > 0) {
			// `deleted_at` wins over the retry: a message a moderator deleted
			// mid-batch must not be re-pended, because `claim_messages()`
			// selects only `deleted_at IS NULL` rows — a `retry_wait` row with
			// a deletion stamp is claimable by nothing and never counted away,
			// which is exactly the phantom-queue state migration 0002 exists
			// to prevent. Same terminal `skipped` state the trigger writes.
			const { rows: rescheduled } = await client.query<{
				id: string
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
                  worker_id = NULL, lease_until = NULL
            WHERE id = ANY($1::text[]) AND ai_status = 'claimed' AND worker_id = $2
            RETURNING id, ai_status`,
				[
					missing,
					ctx.workerId,
					ctx.config.maxAttempts,
					ctx.config.retryBackoffBaseMs,
				],
			)
			const statusById = new Map(rescheduled.map((r) => [r.id, r.ai_status]))
			for (const id of missing) {
				const msg = byId.get(id)
				const status = statusById.get(id)
				if (status === "skipped") {
					// Not a requeue: the row is terminal, so saying "requeued
					// for another attempt" would send an operator looking for
					// work that will never happen.
					workerLog.debug(
						{ trace: traceId(id), messageId: id, stage: "dequeued" },
						"message was deleted mid-batch — left the queue instead of retrying",
					)
					ctx.stats.skipped += 1
					continue
				}
				logMessageRequeued({
					trace: traceId(id),
					messageId: id,
					reason: "omitted_by_model",
					detail: "the model returned no verdict for this message",
					attempts: msg ? msg.attempts : null,
					createdAt: msg?.createdAt,
				})
			}
		}
		await client.query("COMMIT")
	} catch (e) {
		await client.query("ROLLBACK")
		// Leave the rows claimed. The lease lapses and another worker retries
		// them; that is strictly better than guessing which side of the write
		// failed and double-writing a verdict.
		throw e
	} finally {
		client.release()
	}
}
export async function writeVerdictsBatch(
	ctx: ModerationWorker,
	client: PoolClient,
	items: ReadonlyArray<{
		msg: ClaimedMessage
		v: ParsedVerdict
	}>,
	durationMs: number,
): Promise<void> {
	if (items.length === 0) return
	// 1. Batch upsert into verdicts table in a single query
	const verdictRowsSql: string[] = []
	const verdictValues: unknown[] = []
	let vp = 1
	for (const { msg, v } of items) {
		const isError = v.status === "error"
		verdictRowsSql.push(
			`($${vp++}, $${vp++}, $${vp++}, $${vp++}, $${vp++}, $${vp++}, $${vp++}, $${vp++}, $${vp++}::jsonb, $${vp++}, $${vp++}, $${vp++}, $${vp++})`,
		)
		verdictValues.push(
			msg.id,
			isError ? "error" : v.status,
			v.reason ?? null,
			v.score,
			v.confidence,
			v.flags,
			v.categories,
			v.analysis,
			JSON.stringify(v.evidence),
			ctx.llm.modelLabel ?? null,
			isError ? null : v.action,
			// The batch's moderation-call latency. `verdicts.duration_ms` is the
			// only place this exists: `verdictNotifier` reads it for the dashboard
			// badge, and it has read NULL on every row since the column was created
			// because nothing on the write path ever populated it.
			durationMs,
			// `verdictParser` has always stamped the policy that actually ruled
			// (`v.policyVersion`), but this INSERT omitted the column, so every
			// row carried NULL and the audit trail could not say which policy
			// version produced a deletion. The parser's value wins over anything
			// the model echoed back.
			v.policyVersion ?? null,
		)
	}
	await client.query(
		`INSERT INTO verdicts
         (message_id, status, reason, score, confidence, flags, categories,
          analysis, evidence, model, action, duration_ms, policy_version)
       VALUES ${verdictRowsSql.join(", ")}
       ON CONFLICT (message_id) DO UPDATE SET
         status = EXCLUDED.status,
         reason = EXCLUDED.reason,
         score = EXCLUDED.score, confidence = EXCLUDED.confidence,
         flags = EXCLUDED.flags, categories = EXCLUDED.categories,
         analysis = EXCLUDED.analysis, evidence = EXCLUDED.evidence,
         model = EXCLUDED.model,
         action = EXCLUDED.action,
         duration_ms = EXCLUDED.duration_ms,
         policy_version = EXCLUDED.policy_version,
         auto_delete_state = CASE
           WHEN verdicts.status IS DISTINCT FROM EXCLUDED.status
             OR verdicts.score IS DISTINCT FROM EXCLUDED.score
             OR verdicts.categories IS DISTINCT FROM EXCLUDED.categories
             OR verdicts.flags IS DISTINCT FROM EXCLUDED.flags
             OR verdicts.confidence IS DISTINCT FROM EXCLUDED.confidence
             OR verdicts.action IS DISTINCT FROM EXCLUDED.action
             OR verdicts.policy_version IS DISTINCT FROM EXCLUDED.policy_version
           THEN NULL
           ELSE verdicts.auto_delete_state
         END,
         auto_delete_claimed_at = CASE
           WHEN verdicts.status IS DISTINCT FROM EXCLUDED.status
             OR verdicts.score IS DISTINCT FROM EXCLUDED.score
             OR verdicts.categories IS DISTINCT FROM EXCLUDED.categories
             OR verdicts.flags IS DISTINCT FROM EXCLUDED.flags
             OR verdicts.confidence IS DISTINCT FROM EXCLUDED.confidence
             OR verdicts.action IS DISTINCT FROM EXCLUDED.action
             OR verdicts.policy_version IS DISTINCT FROM EXCLUDED.policy_version
           THEN NULL
           ELSE verdicts.auto_delete_claimed_at
         END,
         -- A changed verdict is new work, so the enforcement attempt budget
         -- starts over. Without this, a message edited and re-judged into a
         -- genuinely retryable failure would inherit the exhausted budget of
         -- the previous verdict and be abandoned on its first attempt.
         auto_delete_attempts = CASE
           WHEN verdicts.status IS DISTINCT FROM EXCLUDED.status
             OR verdicts.score IS DISTINCT FROM EXCLUDED.score
             OR verdicts.categories IS DISTINCT FROM EXCLUDED.categories
             OR verdicts.flags IS DISTINCT FROM EXCLUDED.flags
             OR verdicts.confidence IS DISTINCT FROM EXCLUDED.confidence
             OR verdicts.action IS DISTINCT FROM EXCLUDED.action
             OR verdicts.policy_version IS DISTINCT FROM EXCLUDED.policy_version
           THEN 0
           ELSE verdicts.auto_delete_attempts
         END,
         updated_at = (extract(epoch from now())*1000)::bigint`,
		verdictValues,
	)
	// 2. Batch insert into analysis_attempts in a single query
	const attemptRowsSql: string[] = []
	const attemptValues: unknown[] = []
	let ap = 1
	for (const { msg, v } of items) {
		const isError = v.status === "error"
		attemptRowsSql.push(
			`($${ap++}, $${ap++}, $${ap++}, $${ap++}, $${ap++}, $${ap++}, $${ap++}, $${ap++})`,
		)
		attemptValues.push(
			msg.id,
			ctx.workerId,
			msg.attempts,
			isError ? "parse_error" : "success",
			v.perMessageError ?? null,
			v.perMessageError ? v.analysis : null,
			ctx.llm.modelLabel ?? null,
			durationMs,
		)
	}
	await client.query(
		`INSERT INTO analysis_attempts
         (message_id, worker_id, attempt, outcome, error_code, error_message, model, duration_ms)
       VALUES ${attemptRowsSql.join(", ")}`,
		attemptValues,
	)
	// 3. Complete judged messages; reschedule error verdicts without enforcement.
	const messageIds = items.map(({ msg }) => msg.id)
	const updated = await client.query(
		`UPDATE messages
          SET ai_status = CASE WHEN id = ANY($3::text[]) THEN
            CASE WHEN attempts >= $4 THEN 'dead' ELSE 'retry_wait' END
            ELSE 'analyzed' END,
            ready_for_work_at = CASE WHEN id = ANY($3::text[]) THEN
              (extract(epoch from now())*1000)::bigint +
              CASE WHEN attempts >= $4 THEN 900000 ELSE
                LEAST(900000, $5::bigint * (1::bigint << LEAST(GREATEST(attempts - 1, 0), 20))) END
              ELSE ready_for_work_at END,
            worker_id = NULL, lease_until = NULL
        WHERE id = ANY($1::text[]) AND ai_status = 'claimed' AND worker_id = $2`,
		[
			messageIds,
			ctx.workerId,
			items.filter(({ v }) => v.status === "error").map(({ msg }) => msg.id),
			ctx.config.maxAttempts,
			ctx.config.retryBackoffBaseMs,
		],
	)
	// Replaces the deferred trigger dropped in 0028: every row we just flipped
	// to `analyzed` must correspond to a verdict we wrote above.
	if (updated.rowCount !== messageIds.length) {
		throw new Error(
			`invariant violated: ${messageIds.length} verdicts written but ` +
				`${updated.rowCount} messages transitioned — a claimed message ` +
				`was taken by another worker mid-batch`,
		)
	}
	// 4. Update stats and write trace logs
	for (const { msg, v } of items) {
		const isError = v.status === "error"
		if (isError) {
			if (msg.attempts >= ctx.config.maxAttempts) ctx.stats.dead += 1
			else ctx.stats.retried += 1
		} else ctx.stats.analyzed += 1
		logVerdictWritten({
			trace: traceId(msg.id),
			messageId: msg.id,
			status: isError ? "error" : v.status,
			score: v.score,
			attempts: msg.attempts,
			createdAt: msg.createdAt,
			perMessageError: v.perMessageError ?? null,
		})
	}
}
/**
 * The batch never produced usable results. Reschedule every message with
 * exponential backoff, then automatic recovery cooldown at the attempt cap.
 */
