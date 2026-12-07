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
	initializeDatabase,
} from "../src/core/database/drizzle.js"
import { createChildLogger } from "../src/core/logger/index.js"
import { MemoryBank } from "../src/plugins/memory/bank.js"
import { MemoryClient } from "../src/plugins/memory/client.js"

const logger = createChildLogger("memory-backfill")

/**
 * Read a `--flag value` pair, or undefined when absent.
 */
function flag(name: string): string | undefined {
	const index = process.argv.indexOf(`--${name}`)
	if (index === -1) return undefined
	return process.argv[index + 1]
}

/**
 * Free bytes on the filesystem holding `path`, or null when it cannot be read.
 *
 * `statfs` is stdlib and needs no dependency. It is the RIGHT check for this
 * script: the bank shares a host with the production backend and its Postgres,
 * and a backfill that fills the disk does not degrade — it takes down every
 * service on the box, including the one the bank exists to serve.
 */
async function freeBytes(path: string): Promise<number | null> {
	try {
		const { statfs } = await import("node:fs/promises")
		const s = await statfs(path)
		return s.bavail * s.bsize
	} catch {
		return null
	}
}

async function main(): Promise<void> {
	const maxBatches = Number(flag("max-batches") ?? Number.POSITIVE_INFINITY)
	const batchSize = Number(flag("batch-size") ?? 100)
	const pruneOnly = process.argv.includes("--prune-only")
	// Floor in MB. 3000 is deliberately far above "the disk is full": the
	// Postgres WAL, the next release, and the OS all need headroom on a host
	// already at 92% before this feature existed.
	const minFreeMb = Number(flag("min-free-mb") ?? 3000)

	// Open the pool BEFORE reading the watermark: `getDatabase()` throws when
	// the pool was never initialised, and that failure reads as "backfill
	// failed" with no clue that a single missing call caused it.
	await initializeDatabase()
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
		// Measured on this bank: ~64KB of Postgres per document (one verdict +
		// its action fact, the embedding, and ~110 graph links). 44k documents
		// is therefore ~2.9GB, which is why the floor below is not generous.
		const floorBytes = minFreeMb * 1024 * 1024
		while (batches < maxBatches) {
			const free = await freeBytes(config.HINDSIGHT_DISK_PATH)
			if (free !== null && free < floorBytes) {
				// Stop cleanly rather than filling the disk. The watermark is
				// already durable, so resuming later costs nothing but time —
				// and a full disk would take down the backend, the frontend and
				// every other service on this host.
				logger.error(
					{
						freeMb: Math.round(free / 1024 / 1024),
						floorMb: minFreeMb,
						documents,
					},
					"Free disk below the floor — stopping the backfill here",
				)
				process.exitCode = 2
				break
			}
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
					freeMb: free === null ? null : Math.round(free / 1024 / 1024),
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
