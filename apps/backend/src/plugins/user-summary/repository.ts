/**
 * Data access for the daily member summaries.
 *
 * The SQL lives in `digest.ts` because it is the definition of what a digest
 * IS; this file is the seam the service depends on, so the summariser can be
 * unit-tested against a stub without a live Postgres.
 */

import { and, count, eq, sql } from "drizzle-orm"
import type { DatabaseHandle } from "../../core/database/handle.js"
import { userDailySummariesTable } from "../../core/database/schema.js"
import {
	collectDayDigest,
	readUserSummaries,
	type SummaryDay,
	saveSummary,
	type UserDayDigest,
	type UserDaySummary,
} from "./digest.js"

export class UserSummaryRepository {
	constructor(private readonly db: DatabaseHandle) {}

	/** Every member who posted on `day`, with the counts the model receives. */
	async collectDay(input: {
		day: SummaryDay
		guildId?: string
	}): Promise<UserDayDigest[]> {
		return collectDayDigest(this.db, input)
	}

	/**
	 * Which members already have a summary for `day`.
	 *
	 * Read as a set of `user_id`s rather than by joining the digest: the
	 * summariser only needs to know what is missing, and a second query that
	 * returns whole rows would pay for text it is about to discard.
	 */
	async summarisedUserIds(input: {
		day: SummaryDay
		guildId?: string
	}): Promise<Set<string>> {
		const scope = [eq(userDailySummariesTable.day, input.day)]
		if (input.guildId) {
			scope.push(eq(userDailySummariesTable.guild_id, input.guildId))
		}
		const rows = await this.db
			.select({ user_id: userDailySummariesTable.user_id })
			.from(userDailySummariesTable)
			.where(and(...scope))
		return new Set(rows.map((row) => row.user_id))
	}

	async save(input: {
		digest: UserDayDigest
		summary: string
		model: string | null
	}): Promise<void> {
		return saveSummary(this.db, input)
	}

	async latest(input: {
		userId: string
		guildId?: string
		limit: number
	}): Promise<UserDaySummary[]> {
		return readUserSummaries(this.db, input)
	}

	/**
	 * The newest day that has any summary, and how many rows exist.
	 *
	 * Used by the operator status read: "the cron has not run since Tuesday" is
	 * only visible if something reports the newest stored day.
	 */
	async status(): Promise<{
		newestDay: SummaryDay | null
		rows: number
		users: number
	}> {
		const [newest, totals] = await Promise.all([
			this.db
				.select({ day: userDailySummariesTable.day })
				.from(userDailySummariesTable)
				.orderBy(sql`${userDailySummariesTable.day} DESC`)
				.limit(1),
			this.db
				.select({
					rows: count(),
					users: sql<number>`COUNT(DISTINCT ${userDailySummariesTable.user_id})::int`,
				})
				.from(userDailySummariesTable),
		])
		return {
			newestDay: newest[0]?.day ?? null,
			rows: Number(totals[0]?.rows ?? 0),
			users: Number(totals[0]?.users ?? 0),
		}
	}
}
