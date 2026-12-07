/**
 * Backfill the Hindsight bank from existing verdicts.
 *
 * Run ON THE HOST that has both the database and the bank (orange):
 *
 *   sudo -n /usr/local/bin/bws-exec gmw bash -c \
 *     'cd /opt/gmw/current/apps/backend && \
 *      HINDSIGHT_WRITE=true pnpm exec tsx scripts/memory-backfill.ts'
 *
 * Progress lives in `memory_sync_state`, so the script is resumable and safe to
 * re-run: it starts from the watermark and stops when a batch comes back empty.
 * Re-imports are idempotent by document id (`document_conflict=replace`), but
 * they are NOT cheap — every fact is re-embedded — so do not re-run for fun.
 *
 * Flags:
 *   --max-batches N   stop after N batches (default: drain everything)
 *   --batch-size N    documents per archive (default 100)
 *   --prune-only      skip the sync and only enforce the document cap
 */

import { config } from "../src/core/config/index.js"
import {
	closeDrizzleDatabase,
	getDatabase,
} from "../src/core/database/drizzle.js"
import { createChildLogger } from "../src/core/logger/index.js"
import { MemoryBank } from "../src/plugins/memory/bank.js"
import { MemoryClient } from "../src/plugins/memory/client.js"

const logger = createChildLogger("memory-backfill")

/** Read a `--flag value` pair, or undefined when absent. */
function flag(name: string): string | undefined {
	const index = process.argv.indexOf(`--${name}`)
	if (index === -1) return undefined
	return process.argv[index + 1]
}

async function main(): Promise<void> {
	const maxBatches = Number(flag("max-batches") ?? Number.POSITIVE_INFINITY)
	const batchSize = Number(flag("batch-size") ?? 100)
	const pruneOnly = process.argv.includes("--prune-only")

	const client = new MemoryClient({
		url: config.HINDSIGHT_URL,
		bank: config.HINDSIGHT_BANK,
		timeoutMs: 120_000,
		minRerank: config.HINDSIGHT_MIN_RERANK,
	})
	const bank = new MemoryBank(getDatabase(), client)

	// Prove the bank is reachable BEFORE looping: otherwise every batch fails
	// the same way and the log is 300 identical warnings.
	const stats = await client.stats()
	if (!stats) {
		logger.error(
			{ url: config.HINDSIGHT_URL, bank: config.HINDSIGHT_BANK },
			"Bank unreachable — nothing to do",
		)
		process.exitCode = 1
		return
	}
	logger.info(
		{
			bank: config.HINDSIGHT_BANK,
			documents: stats.documents,
			observations: stats.observations,
			lastConsolidatedAt: stats.lastConsolidatedAt,
		},
		"Bank reachable",
	)
	if (stats.observations !== 0 || stats.lastConsolidatedAt !== null) {
		// A zero-LLM bank must never have observations. Their presence means
		// consolidation ran, which means a chat model was called and the bank is
		// not the shape this integration assumes.
		logger.error(
			"Bank has observations or a consolidation timestamp — this is NOT a zero-LLM bank; aborting",
		)
		process.exitCode = 1
		return
	}

	if (!pruneOnly) {
		const start = Date.now()
		let batches = 0
		let documents = 0
		let facts = 0
		while (batches < maxBatches) {
			const result = await bank.syncBatch("verdict", batchSize)
			if (result.sent === 0) break
			batches += 1
			documents += result.sent
			facts += result.facts
			logger.info(
				{
					batch: batches,
					documents: result.sent,
					facts: result.facts,
					watermark: result.watermark,
					elapsedMs: Date.now() - start,
				},
				"Batch imported",
			)
			if (result.sent < batchSize) break
		}
		logger.info(
			{ batches, documents, facts, elapsedMs: Date.now() - start },
			"Backfill finished",
		)
	}

	const pruned = await bank.prune(config.HINDSIGHT_MAX_DOCUMENTS)
	logger.info(pruned, "Prune finished")
}

main()
	.catch((err) => {
		logger.error({ err }, "Backfill failed")
		process.exitCode = 1
	})
	.finally(async () => {
		await closeDrizzleDatabase().catch(() => {})
	})
