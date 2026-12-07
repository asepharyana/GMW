/**
 * Periodic writer: feed new verdicts into the bank, and keep it bounded.
 *
 * ## Why a tick and not a post-verdict hook
 *
 * The watermark lives in `memory_sync_state`, so a tick is self-healing: it
 * covers the live stream AND the historical backfill with the same code, and
 * a missed tick (process restart, bank down) is picked up by the next one. A
 * hook into `worker-persist` would have to handle both paths separately and
 * would put a network call inside the transaction that writes verdicts.
 *
 * The tick is cheap when there is nothing to do: one indexed query against
 * `verdicts.updated_at` returns zero rows and the tick ends.
 *
 * ## Why it is not fatal
 *
 * A bank that is down must not take capture, moderation or the dashboard with
 * it. Every failure is logged and the interval keeps running.
 */

import { createChildLogger } from "../../core/logger/index.js"
import type { MemoryBank } from "./bank.js"

const logger = createChildLogger("memory.scheduler")

export interface MemoryWriterSettings {
	enabled: boolean
	/** Milliseconds between sync attempts. */
	intervalMs: number
	/** Documents past this count are pruned, oldest first. */
	maxDocuments: number
	/** How many batches to drain per tick before yielding. */
	maxBatchesPerTick: number
}

export interface MemoryWriterDeps {
	bank: MemoryBank
	settings: MemoryWriterSettings
}

/**
 * Start the writer. Returns a stop function that awaits the in-flight tick.
 *
 * A tick that throws is logged and dropped — the interval keeps running, so a
 * transient database or bank error does not end the writer forever.
 */
export function startMemoryWriter({
	bank,
	settings,
}: MemoryWriterDeps): () => Promise<void> {
	if (!settings.enabled) {
		logger.info(
			"Hindsight writer disabled (HINDSIGHT_WRITE is not true); bank will not be fed",
		)
		return async () => {}
	}
	logger.info(
		{
			intervalMs: settings.intervalMs,
			maxDocuments: settings.maxDocuments,
		},
		"Starting Hindsight writer",
	)

	async function runTick(): Promise<void> {
		let batches = 0
		while (batches < settings.maxBatchesPerTick) {
			const result = await bank.syncBatch()
			if (result.sent === 0) break
			batches += 1
			// A short batch means the backlog is drained; stop rather than pay
			// for another round trip that will return nothing.
			if (result.sent < 100) break
		}
		// Prune AFTER writing: a fresh backfill must not immediately delete the
		// documents it just created, which is what pruning first would do when
		// the bank is already over the cap.
		await bank.prune(settings.maxDocuments)
	}

	let stopped = false
	let inFlight: Promise<void> | undefined
	function tick(): void {
		if (stopped || inFlight) return
		inFlight = runTick()
			.catch((err) => logger.error({ err }, "Memory writer tick failed"))
			.finally(() => {
				inFlight = undefined
			})
	}

	// Do not fire immediately at boot: migrations and the HTTP surface are more
	// urgent, and a first tick during startup competes with them for the pool.
	const timer = setInterval(tick, settings.intervalMs)
	timer.unref?.()

	return async () => {
		stopped = true
		clearInterval(timer)
		await inFlight
	}
}
