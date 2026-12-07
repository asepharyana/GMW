/** ai-moderation worker cycle: one claim, one judgement, one write. */

import { config } from "../../core/config/index.js"
import { createChildLogger } from "../../core/logger/index.js"
import type { ParseBatchResult } from "./parser.js"
import { logCycle, traceId } from "./tracing.js"
import { analyze } from "./worker-analyze.js"
import { claim } from "./worker-claim.js"
import type { WorkerStats } from "./worker-config.js"
import type { ModerationWorker } from "./worker-context.js"
import { handleLlmFailure } from "./worker-failure.js"
import { persist } from "./worker-persist.js"

const workerLog = createChildLogger("ai-moderation")

export async function runOnce(ctx: ModerationWorker): Promise<boolean> {
	const cycleStart = Date.now()
	const messages = await claim(ctx)
	if (messages.length === 0) return false
	ctx.stats.batches += 1
	ctx.stats.claimed += messages.length
	// Snapshot the counters so the heartbeat reports THIS cycle, not the
	// process lifetime. A monotonic total is useless for spotting a batch
	// that suddenly gets slow.
	const before = { ...ctx.stats }
	const trace = traceId(messages[0].id)
	let result: ParseBatchResult
	let llmMs = 0
	try {
		;({ result, llmMs } = await analyze(ctx, messages))
	} catch (e) {
		// The whole LLM call failed (network, timeout, refusal). Every message
		// in the batch takes the same action, and attempts increments so a
		// permanently broken endpoint eventually parks the batch in `failed`
		// instead of retrying forever.
		ctx.stats.llmErrors += 1
		await handleLlmFailure(ctx, messages, e)
		logCycleFor(ctx, before, cycleStart, trace, messages.length)
		return true
	}
	if (result.batchFailed) {
		ctx.stats.batchFailures += 1
		await handleLlmFailure(
			ctx,
			messages,
			new Error(result.batchError ?? "unparseable response"),
		)
		logCycleFor(ctx, before, cycleStart, trace, messages.length)
		return true
	}
	await persist(ctx, messages, result, llmMs)
	logCycleFor(ctx, before, cycleStart, trace, messages.length)
	return true
}
/** Emit one heartbeat per cycle with this cycle's deltas, not lifetime totals. */

/** Emit one heartbeat per cycle with this cycle's deltas, not lifetime totals. */
export function logCycleFor(
	ctx: ModerationWorker,
	before: WorkerStats,
	cycleStart: number,
	trace: string,
	count: number,
): void {
	logCycle({
		workerId: ctx.workerId,
		trace,
		count,
		claimed: ctx.stats.claimed - before.claimed,
		analyzed: ctx.stats.analyzed - before.analyzed,
		retried: ctx.stats.retried - before.retried,
		dead: ctx.stats.dead - before.dead,
		skipped: ctx.stats.skipped - before.skipped,
		llmErrors: ctx.stats.llmErrors - before.llmErrors,
		cycleMs: Date.now() - cycleStart,
	})
}
