/**
 * Periodic summariser: walk the closed days, write the ones that are missing.
 *
 * ## Why a tick and not a hook on message capture
 *
 * The unit of work is a DAY, and a day is only summarisable once it is over.
 * A hook would have to buffer every member's counts until midnight and would
 * put a model call inside the capture path. A tick asks the same question every
 * hour — "which closed day is still missing rows?" — and the answer costs one
 * indexed query per day when there is nothing to do.
 *
 * ## Why it is not fatal
 *
 * A summariser that dies must not take capture, moderation or the dashboard
 * with it. Every failure is logged and the interval keeps running; a day that
 * failed is simply still missing, so the next tick retries it.
 */

import { createChildLogger } from "../../core/logger/index.js"
import type { UserSummaryRepository } from "./repository.js"
import { closedDays, summariseDay } from "./service.js"
import type { SummaryWriter } from "./writer.js"

const logger = createChildLogger("user-summary.scheduler")

export interface UserSummarySettings {
	enabled: boolean
	/** Milliseconds between ticks. */
	intervalMs: number
	/** Model calls in flight at once. */
	concurrency: number
	/** How many closed days back to fill in. */
	maxBackfillDays: number
}

export interface UserSummaryDeps {
	repository: UserSummaryRepository
	writer: SummaryWriter
	settings: UserSummarySettings
}

/**
 * Start the summariser. Returns a stop function that awaits the in-flight tick.
 */
export function startUserSummarizer({
	repository,
	writer,
	settings,
}: UserSummaryDeps): () => Promise<void> {
	if (!settings.enabled) {
		logger.info(
			"User summariser disabled (USER_SUMMARY_ENABLED is not true); no daily summaries will be written",
		)
		return async () => {}
	}
	logger.info(
		{
			intervalMs: settings.intervalMs,
			maxBackfillDays: settings.maxBackfillDays,
			concurrency: settings.concurrency,
		},
		"Starting user summariser",
	)

	async function runTick(): Promise<void> {
		const days = closedDays({
			now: Date.now(),
			maxBackfillDays: settings.maxBackfillDays,
		})
		// Oldest first, so a fresh deployment fills the oldest hole in the
		// backfill window before spending its budget on yesterday again.
		for (const day of [...days].reverse()) {
			const run = await summariseDay({
				repository,
				writer,
				day,
				concurrency: settings.concurrency,
				onMemberError: ({ userId, day: failedDay, error }) => {
					logger.warn(
						{ userId, day: failedDay, err: error },
						"Could not summarise a member day; it stays missing and the next tick retries",
					)
				},
			})
			if (run.members === 0) continue
			logger.info(
				{
					day: run.day,
					members: run.members,
					skipped: run.skipped,
					written: run.written,
					failed: run.failed,
				},
				"Summarised a day",
			)
			// One day per tick is enough: a full backfill is members x days model
			// calls, and doing all of it in one tick would hold the interval open
			// for minutes. The remaining days are picked up next hour.
			if (run.written > 0) break
		}
	}

	let stopped = false
	let inFlight: Promise<void> | undefined
	function tick(): void {
		if (stopped || inFlight) return
		inFlight = runTick()
			.catch((err) => logger.error({ err }, "User summariser tick failed"))
			.finally(() => {
				inFlight = undefined
			})
	}

	// Do not fire immediately at boot: migrations and the HTTP surface are more
	// urgent, and a first tick during startup competes with them for the pool
	// and for the model's rate limit.
	const timer = setInterval(tick, settings.intervalMs)
	timer.unref?.()

	return async () => {
		stopped = true
		clearInterval(timer)
		await inFlight
	}
}
