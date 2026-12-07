/**
 * Bank lifecycle: the watermark, the prune, and the verdict→document feed.
 *
 * ## The watermark lives in Postgres, not in the bank
 *
 * The bank has no "what have you sent me" query that survives a re-import, and
 * `update_mode: "append"` is not a delta — it concatenates and re-embeds the
 * whole document. So progress is tracked here, in `memory_sync_state`, keyed by
 * the max `verdicts.updated_at` already delivered. A rerun resumes from it.
 *
 * ## Why EVERY judged verdict is indexed, not just violations
 *
 * The obvious design — index only deletions — answers exactly one question
 * ("has this been punished before?") and cannot answer the one a member
 * actually asks: "was this kind of message allowed here?". A precedent store
 * containing nothing but violations can only ever confirm guilt, and the
 * strongest defence against a wrongful deletion is a near-identical message
 * the guild chose to leave up.
 *
 * The cost of that decision is dilution: clean verdicts outnumber violations
 * roughly 50:1 on the live database. It is handled at query time with the
 * `status:` tag, not by throwing the evidence away — a question about a
 * deletion filters to violations, a question about whether something is
 * acceptable filters to clean, and a general question sees both.
 */

import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm"
import type { NodePgDatabase } from "drizzle-orm/node-postgres"
import type * as schema from "../../core/database/schema.js"
import {
	memorySyncStateTable,
	messagesTable,
	verdictsTable,
} from "../../core/database/schema.js"
import { createChildLogger } from "../../core/logger/index.js"
import type { MemoryClient } from "./client.js"
import { buildArchive, buildVerdictDocument, countFacts } from "./writer.js"

const logger = createChildLogger("memory.bank")

/**
 * Verdict statuses worth remembering.
 *
 * `error` is excluded deliberately: it means the model call failed, which is
 * not a moderation decision and must never be recalled as precedent.
 */
const INDEXED_STATUSES = ["deleted", "flagged", "clean"] as const

/** One batch is one archive, and one import re-embeds every fact in it. */
const BACKFILL_BATCH = 100

/**
 * How long to wait for one import to land before giving up and retrying later.
 *
 * Generous on purpose: 100 documents is 100+ embedding calls, and a timeout
 * here does not lose data (the watermark stays put), it only costs a re-run. A
 * deadline that is too tight turns a slow bank into a permanently stalled one,
 * because every tick times out on the same batch.
 */
const IMPORT_WAIT_MS = 180_000

export interface SyncState {
	watermark: number
	updatedAt: number
}

export class MemoryBank {
	constructor(
		private readonly db: NodePgDatabase<typeof schema>,
		private readonly client: MemoryClient,
	) {}

	/** Last delivered watermark, or 0 when the bank has never been fed. */
	async readWatermark(kind: string): Promise<number> {
		const rows = await this.db
			.select({ watermark: memorySyncStateTable.watermark })
			.from(memorySyncStateTable)
			.where(eq(memorySyncStateTable.kind, kind))
			.limit(1)
		return Number(rows[0]?.watermark ?? 0)
	}

	/**
	 * Advance the watermark. Monotonic on purpose: two writers racing must not
	 * move it backwards, or the next run re-sends documents it already sent.
	 */
	async writeWatermark(kind: string, watermark: number): Promise<void> {
		const now = Date.now()
		await this.db
			.insert(memorySyncStateTable)
			.values({ kind, watermark, updated_at: now })
			.onConflictDoUpdate({
				target: memorySyncStateTable.kind,
				set: {
					// GREATEST, so a slower writer cannot rewind the pointer.
					watermark: sql`GREATEST(${memorySyncStateTable.watermark}, ${watermark})`,
					updated_at: now,
				},
			})
	}

	/**
	 * Deliver one batch of verdicts newer than the watermark.
	 *
	 * Returns how many documents were sent and the new watermark, so the caller
	 * (a script, or the post-verdict hook) decides when to stop looping.
	 */
	async syncBatch(
		kind = "verdict",
		batchSize = BACKFILL_BATCH,
	): Promise<{ sent: number; facts: number; watermark: number }> {
		const watermark = await this.readWatermark(kind)
		const rows = await this.db
			.select({
				messageId: verdictsTable.message_id,
				status: verdictsTable.status,
				flags: verdictsTable.flags,
				categories: verdictsTable.categories,
				reason: verdictsTable.reason,
				analysis: verdictsTable.analysis,
				action: verdictsTable.action,
				score: verdictsTable.score,
				confidence: verdictsTable.confidence,
				policyVersion: verdictsTable.policy_version,
				updatedAt: verdictsTable.updated_at,
				content: messagesTable.content,
				editedContent: messagesTable.edited_content,
				username: messagesTable.username,
				guildId: messagesTable.guild_id,
				channelId: messagesTable.channel_id,
				createdAt: messagesTable.created_at,
				metadata: messagesTable.metadata,
			})
			.from(verdictsTable)
			.innerJoin(messagesTable, eq(verdictsTable.message_id, messagesTable.id))
			.where(
				and(
					inArray(verdictsTable.status, [...INDEXED_STATUSES]),
					gt(verdictsTable.updated_at, watermark),
					isNotNull(messagesTable.guild_id),
				),
			)
			// Ascending so the watermark advances monotonically across batches.
			.orderBy(verdictsTable.updated_at)
			.limit(batchSize)
		if (rows.length === 0) return { sent: 0, facts: 0, watermark }

		const documents = rows.map((row) =>
			buildVerdictDocument({
				messageId: row.messageId,
				guildId: row.guildId,
				channelId: row.channelId,
				username: row.username,
				createdAt: Number(row.createdAt),
				status: row.status,
				flags: row.flags ?? [],
				categories: row.categories ?? [],
				reason: row.reason,
				analysis: row.analysis,
				action: row.action,
				score: row.score,
				confidence: row.confidence,
				policyVersion: row.policyVersion,
				content: row.editedContent ?? row.content,
				metadata: row.metadata,
			}),
		)
		const facts = countFacts(documents)
		if (facts === 0) {
			// Never upload an archive whose documents carry no facts: it imports
			// "successfully" and is never recallable.
			logger.error(
				{ rows: rows.length },
				"Refusing to import a batch with zero facts",
			)
			return { sent: 0, facts: 0, watermark }
		}
		const archive = buildArchive(documents)
		// `ok` means LANDED, not accepted: the import is async, so a 202 whose
		// operation later fails must not advance the watermark.
		const result = await this.client.importDocuments(archive, {
			waitMs: IMPORT_WAIT_MS,
		})
		if (!result.ok) {
			// The watermark does NOT move: the next run retries this batch. A
			// watermark that advanced past a failed import would lose those
			// verdicts permanently.
			logger.warn(
				{
					rows: rows.length,
					watermark,
					operationId: result.operationId,
					status: result.status,
				},
				"Import did not land — watermark left in place so the batch retries",
			)
			return { sent: 0, facts: 0, watermark }
		}
		const next = Number(rows[rows.length - 1]?.updatedAt ?? watermark)
		await this.writeWatermark(kind, next)
		logger.info(
			{ documents: documents.length, facts, watermark: next },
			"Imported verdict batch into the memory bank",
		)
		return { sent: documents.length, facts, watermark: next }
	}

	/**
	 * Delete bank documents beyond the cap, oldest first.
	 *
	 * Age is NOT consulted here: the bank's document list carries no reliable
	 * creation timestamp on every row, and an unparseable date is not evidence
	 * of age. The count rule alone is what keeps an unbounded bank bounded.
	 *
	 * Sequential, deliberately — parallel deletes deadlock the bank's
	 * operations against Postgres.
	 */
	async prune(
		maxDocuments: number,
	): Promise<{ deleted: number; kept: number }> {
		const stats = await this.client.stats()
		if (!stats) return { deleted: 0, kept: 0 }
		let remaining = stats.documents - maxDocuments
		if (remaining <= 0) return { deleted: 0, kept: stats.documents }
		let deleted = 0
		// Re-list rather than advance an offset: deleting shifts the pages under
		// the caller, and a row's position is `offset + index`, not `index`.
		while (remaining > 0) {
			const ids = await this.client.listDocuments(Math.min(remaining, 200))
			if (ids.length === 0) break
			let progressed = false
			for (const id of ids) {
				// Only touch our own namespace. The bank could be shared, and
				// `DELETE /documents/{id}` cascades with no undo.
				if (!id.startsWith("gmw:")) continue
				const ok = await this.client.deleteDocument(id)
				if (ok) {
					deleted += 1
					remaining -= 1
					progressed = true
				}
				if (remaining <= 0) break
			}
			if (!progressed) break
		}
		if (deleted > 0) {
			logger.info(
				{ deleted, kept: stats.documents - deleted },
				"Pruned memory bank documents past the cap",
			)
		}
		return { deleted, kept: stats.documents - deleted }
	}
}
