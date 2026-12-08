/**
 * The daily summariser: for each closed day, one sentence per member.
 *
 * ## Why a day and not a stream
 *
 * A summary of "how was this member's day" cannot be written while the day is
 * still happening. Running on closed days also makes the work idempotent: the
 * same day can be retried as often as needed, and a missed tick costs nothing
 * because the next tick sees the same unfinished day.
 *
 * ## Why a member with no activity gets no row
 *
 * An absent row means "nothing happened that day". Writing a row that says
 * "quiet" would be indistinguishable, later, from a summary whose collection
 * failed — and the reader would have no way to tell which they are looking at.
 * So the loop iterates the members the digest found, never the guild roster.
 *
 * ## Failure is per member, not per run
 *
 * One member's failed call must not discard the other forty. Each save is
 * independent, the failure is logged with the member and day, and the next tick
 * retries that member because the day is still incomplete.
 */

import type { SummaryDay } from "./digest.js"
import type { UserSummaryRepository } from "./repository.js"
import type { SummaryWriter } from "./writer.js"

export interface SummariseRun {
	day: SummaryDay
	/** Members that had activity on the day. */
	members: number
	/** Members already summarised before this run. */
	skipped: number
	written: number
	failed: number
}

/**
 * Summarise one day, skipping members already covered.
 *
 * Concurrency is bounded by the caller's `concurrency`, and it is a ceiling on
 * model calls in flight — not a batch size. There is no batching here because
 * each member's digest is its own prompt; merging members into one call would
 * make a single bad response lose several members' summaries at once.
 */
export async function summariseDay(deps: {
	repository: UserSummaryRepository
	writer: SummaryWriter
	day: SummaryDay
	guildId?: string
	concurrency: number
	/** Called per member failure, so the caller owns the log destination. */
	onMemberError?: (input: {
		userId: string
		day: SummaryDay
		error: unknown
	}) => void
}): Promise<SummariseRun> {
	const digests = await deps.repository.collectDay({
		day: deps.day,
		guildId: deps.guildId,
	})
	const run: SummariseRun = {
		day: deps.day,
		members: digests.length,
		skipped: 0,
		written: 0,
		failed: 0,
	}
	if (digests.length === 0) return run
	const done = await deps.repository.summarisedUserIds({
		day: deps.day,
		guildId: deps.guildId,
	})
	const pending = digests.filter((digest) => !done.has(digest.userId))
	run.skipped = digests.length - pending.length
	if (pending.length === 0) return run

	let cursor = 0
	const workers = Math.max(1, Math.min(deps.concurrency, pending.length))
	const worker = async (): Promise<void> => {
		while (cursor < pending.length) {
			const digest = pending[cursor]
			cursor += 1
			if (!digest) continue
			try {
				const summary = await deps.writer.summarize(digest)
				await deps.repository.save({
					digest,
					summary,
					model: deps.writer.modelLabel,
				})
				run.written += 1
			} catch (error) {
				run.failed += 1
				deps.onMemberError?.({
					userId: digest.userId,
					day: deps.day,
					error,
				})
			}
		}
	}
	await Promise.all(Array.from({ length: workers }, worker))
	return run
}

/**
 * The closed days worth summarising, newest first.
 *
 * `today` is injected so the range is testable and so a manual run can name the
 * day it means. Yesterday is the newest: today is not over, and a summary of a
 * partial day would be corrected — and therefore paid for twice — every hour.
 */
export function closedDays(input: {
	now: number
	maxBackfillDays: number
}): SummaryDay[] {
	const days: SummaryDay[] = []
	const today = new Date(input.now)
	for (let offset = 1; offset <= input.maxBackfillDays; offset += 1) {
		const d = new Date(
			today.getFullYear(),
			today.getMonth(),
			today.getDate() - offset,
		)
		days.push(
			`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
		)
	}
	return days
}
