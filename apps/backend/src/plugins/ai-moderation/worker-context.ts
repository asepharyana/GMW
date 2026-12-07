/** ai-moderation worker context: the fields every worker step reads. */

import { randomUUID } from "node:crypto"
import { LRUCache } from "lru-cache"
import pLimit from "p-limit"
import type { Pool } from "pg"
import { createChildLogger } from "../../core/logger/index.js"
import type { LlmGateway } from "./llm.js"
import type { NicknameCacheEntry } from "./vision.js"
import { MediaVisionCacheService } from "./vision-cache.js"
import { analyze, analyzeNicknames } from "./worker-analyze.js"
import {
	assertLeaseCoversLlmTimeout,
	type ClaimedMessage,
	DEFAULT_WORKER_CONFIG,
	emptyStats,
	type WorkerConfig,
	type WorkerStats,
} from "./worker-config.js"
import { start, stop } from "./worker-loop.js"
import { runOnce } from "./worker-run.js"

const workerLog = createChildLogger("ai-moderation")

export class ModerationWorker {
	readonly pool: Pool
	readonly llm: LlmGateway
	/**
	 * Describes attached images before moderation. Optional: when absent the
	 * shared default client is created on first use, so production wiring is
	 * unchanged while tests can inject a stub instead of calling a real model.
	 */
	readonly vision: LlmGateway | undefined
	readonly config: WorkerConfig
	readonly mediaVisionCache: MediaVisionCacheService
	readonly visionLimit: ReturnType<typeof pLimit>
	// No TTL: an unchanged name remains judged. Evicted entries reload from PostgreSQL.
	readonly nicknameCache = new LRUCache<string, NicknameCacheEntry>({
		max: 10000,
	})
	readonly workerId: string
	stopped = false
	loop: Promise<void> | null = null
	readonly stats: WorkerStats = emptyStats()
	constructor(
		pool: Pool,
		llm: LlmGateway,
		config?: Partial<WorkerConfig>,
		vision?: LlmGateway,
	) {
		this.pool = pool
		this.llm = llm
		this.vision = vision
		this.config = { ...DEFAULT_WORKER_CONFIG, ...config }
		assertLeaseCoversLlmTimeout(this.config)
		this.mediaVisionCache = new MediaVisionCacheService(pool)
		this.visionLimit = pLimit(
			this.config.visionConcurrency ??
				DEFAULT_WORKER_CONFIG.visionConcurrency ??
				1,
		)
		// A fresh id per process is the point: a restarted worker must not be able
		// to reclaim its own previous leases and reprocess them.
		this.workerId = `w-${randomUUID().slice(0, 8)}`
		workerLog.info(
			{
				workerId: this.workerId,
				...this.config,
			},
			"moderation worker constructed",
		)
	}

	/** Test seam: the batch analysis, without claiming from the queue. */
	analyze(messages: ClaimedMessage[]) {
		return analyze(this, messages)
	}

	/** Test seam: the nickname lane alone. */
	analyzeNicknames(messages: ClaimedMessage[]) {
		return analyzeNicknames(this, messages)
	}

	/** Claim work, process it, write verdicts. Returns false when drained. */
	runOnce(): Promise<boolean> {
		return runOnce(this)
	}

	async start(): Promise<void> {
		return start(this)
	}

	async stop(): Promise<void> {
		return stop(this)
	}
}
