/** ai-moderation startup: build the worker from config and run its loop. */

import { config } from "../../core/config/index.js"
import { getDrizzlePool } from "../../core/database/drizzle.js"
import { createChildLogger } from "../../core/logger/index.js"
import { createDefaultGateway } from "./llm.js"
import { ModerationWorker } from "./worker-context.js"

const startLog = createChildLogger("moderation-worker")

/**
 * Run migrations, build the worker, and start its claim loop.
 *
 * Returns a stop function that releases this worker's claims so a peer can take
 * over immediately rather than waiting out the lease.
 */
export async function startModerationWorker(): Promise<() => Promise<void>> {
	// NOT a migration point. `main()` migrates before it opens the HTTP surface,
	// and the worker only ever starts after that — so a migration here was a
	// third pass over the same advisory lock on every boot, for a schema that
	// was already current. The pool is likewise already open: `getDrizzlePool()`
	// below reads it.
	const gateway = createDefaultGateway()
	const worker = new ModerationWorker(getDrizzlePool(), gateway, {
		claimBatchSize: config.AI_ANALYSIS_MAX_BATCH_SIZE,
		leaseMs: config.AI_ANALYSIS_PROCESSING_TIMEOUT_MS,
		llmTimeoutMs: config.AI_ANALYSIS_LLM_TIMEOUT_MS,
		// The vision pre-pass runs before the moderation call and holds the same
		// lease, so the lease assertion is against this + llmTimeoutMs.
		visionTimeoutMs: config.AI_LLM_VISION_ANALYSIS_TIMEOUT_MS,
		idlePollMs: config.AI_ANALYSIS_POLL_INTERVAL_MS,
		maxAttempts: config.AI_ANALYSIS_MAX_ATTEMPTS,
		retryBackoffBaseMs: config.AI_ANALYSIS_RETRY_BACKOFF_MS,
		// Preceding messages shown alongside each judged one, so "balasan itu"
		// has a referent. 0 turns the block off; it is not a quality dial.
		contextWindow: config.AI_MODERATION_CONTEXT_WINDOW,
		// Channels deliberately outside moderation. Still captured, never judged.
		skipChannelIds: config.AI_SKIP_ANALYSIS_CHANNEL_IDS,
		// Same, for individual threads. Needed because a thread's messages carry
		// the PARENT id in channel_id, so the channel list cannot name a thread.
		skipThreadIds: config.AI_SKIP_ANALYSIS_THREAD_IDS,
		// Same, for high-volume bots (Jockie Music's now-playing embeds). The
		// env var was declared and read by nothing until now, so every one of
		// those embeds paid a full analysis cycle per batch, forever.
		skipUserIds: config.AI_SKIP_ANALYSIS_USER_IDS,
		// Ceiling on the vision pre-pass fan-out. Uncapped, a 40-message image
		// batch opened 40 simultaneous vision calls and the provider throttled
		// the batch.
		visionConcurrency: config.AI_LLM_MEDIA_MAX_CONCURRENT,
	})
	startLog.info(
		{
			workerId: worker.workerId,
			model: gateway.modelLabel,
		},
		"worker ready",
	)
	await worker.start()
	return async () => {
		startLog.info({ stats: worker.stats }, "releasing claims")
		await worker.stop()
	}
}
