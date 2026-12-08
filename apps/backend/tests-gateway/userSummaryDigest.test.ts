/**
 * The digest SQL, against a real Postgres.
 *
 * WHY THIS FILE EXISTS
 *
 * `tests/userDailySummary.test.ts` stubs the repository, so it pins the
 * scheduler's behaviour and nothing about the SQL. The digest is the half that
 * can be wrong while every unit test stays green: `COUNT(*)` next to a join that
 * multiplies rows reports a number, and it is the wrong number. That is exactly
 * what an earlier draft of `collectDayDigest` did — a LATERAL unnest of
 * `categories` in the same query as the counts turned `messageCount` into a
 * count of labels.
 *
 * So this file seeds known rows and asserts the exact counts, the exact
 * per-member category ranking, and that a member whose verdicts carry empty
 * arrays gets an empty ranking rather than a NULL or a fabricated entry.
 *
 * A REAL CONSTRAINT IS PART OF THE TEST. `verdicts_reason_check` requires a
 * reason on every `deleted` row, and `assert_analyzed_has_verdict` requires a
 * verdict for every `analyzed` message. Seeding around either would test a shape
 * production cannot store, so the fixtures satisfy them the way the pipeline
 * does.
 */

import { drizzle } from "drizzle-orm/node-postgres"
import type pg from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import * as schema from "../src/core/database/schema.js"
import {
	collectDayDigest,
	dayBounds,
	saveSummary,
} from "../src/plugins/user-summary/digest.js"
import { UserSummaryRepository } from "../src/plugins/user-summary/repository.js"
import { type IsolatedPool, tryCreateIsolatedPool } from "./isolated-pool.js"

const GUILD = "g-summary"
const DAY = "2026-12-07"
let pool: pg.Pool | null = null
let isolation: IsolatedPool | null = null
let reachable = false

beforeAll(async () => {
	isolation = await tryCreateIsolatedPool("user-summary-digest")
	if (!isolation) return
	pool = isolation.pool
	reachable = true
})

afterAll(async () => {
	await isolation?.cleanup()
})

/** Midday of the local day, offset by minutes — always inside `dayBounds`. */
function at(minutes: number): number {
	return dayBounds(DAY).start + 12 * 3_600_000 + minutes * 60_000
}

async function seed(
	rows: Array<{
		id: string
		userId: string
		username: string
		channel: string
		minutes: number
		/** Omitted means "not judged": no verdict row at all. */
		verdict?: {
			status: "deleted" | "clean" | "error"
			categories?: string[]
			flags?: string[]
		}
	}>,
): Promise<void> {
	if (!pool) throw new Error("no pool")
	await pool.query(
		"TRUNCATE messages, verdicts, analysis_attempts, attachments, user_daily_summaries",
	)
	for (const row of rows) {
		await pool.query(
			`INSERT INTO messages
         (id, guild_id, channel_id, user_id, username, content, created_at, ai_status)
       VALUES ($1, $2, $3, $4, $5, 'probe body', $6, $7)`,
			[
				row.id,
				GUILD,
				row.channel,
				row.userId,
				row.username,
				at(row.minutes),
				// `assert_analyzed_has_verdict` ties the two together, so the
				// status follows the fixture instead of being set independently.
				row.verdict ? "analyzed" : "pending",
			],
		)
		if (!row.verdict) continue
		await pool.query(
			`INSERT INTO verdicts
         (message_id, status, flags, categories, confidence, analysis, evidence, reason, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 0.9, 'probe', '[]'::jsonb, $5, $6, $6)`,
			[
				row.id,
				row.verdict.status,
				row.verdict.flags ?? [],
				row.verdict.categories ?? [],
				// `verdicts_reason_check`: every deleted verdict carries a reason.
				row.verdict.status === "deleted" ? "probe reason" : null,
				at(row.minutes),
			],
		)
	}
}

function db() {
	if (!pool) throw new Error("no pool")
	return drizzle(pool, { schema })
}

describe("collectDayDigest", () => {
	test("counts messages, not category labels", async () => {
		if (!reachable) return
		await seed([
			{
				id: "p1",
				userId: "u-asep",
				username: "asep",
				channel: "c1",
				minutes: 0,
				verdict: {
					status: "deleted",
					categories: ["spam", "judi"],
					flags: ["link"],
				},
			},
			{
				id: "p2",
				userId: "u-asep",
				username: "asep-renamed",
				channel: "c2",
				minutes: 5,
				verdict: { status: "clean" },
			},
			{
				id: "p3",
				userId: "u-asep",
				username: "asep-renamed",
				channel: "c1",
				minutes: 9,
				verdict: {
					status: "deleted",
					categories: ["spam"],
					flags: ["link", "caps"],
				},
			},
			{
				id: "p4",
				userId: "u-budi",
				username: "budi",
				channel: "c1",
				minutes: 12,
				verdict: { status: "error" },
			},
		])
		const digests = await collectDayDigest(db(), { day: DAY, guildId: GUILD })
		const asep = digests.find((d) => d.userId === "u-asep")
		const budi = digests.find((d) => d.userId === "u-budi")
		expect(asep).toBeDefined()
		expect(budi).toBeDefined()
		if (!asep || !budi) return

		// 3 messages even though the verdicts carry 3 category labels and 3 flags.
		expect(asep.messageCount).toBe(3)
		expect(asep.channelCount).toBe(2)
		expect(asep.deletedCount).toBe(2)
		expect(asep.cleanCount).toBe(1)
		expect(asep.errorCount).toBe(0)
		// The name carried at the END of the day wins.
		expect(asep.username).toBe("asep-renamed")
		// Frequency ranking, descending, and a category on two messages counts 2.
		expect(asep.topCategories).toEqual([
			{ name: "spam", count: 2 },
			{ name: "judi", count: 1 },
		])
		expect(asep.topFlags).toEqual([
			{ name: "link", count: 2 },
			{ name: "caps", count: 1 },
		])
		expect(budi.messageCount).toBe(1)
		expect(budi.errorCount).toBe(1)
		// Empty arrays are an empty ranking, never a NULL or a placeholder entry.
		expect(budi.topCategories).toEqual([])
		expect(budi.topFlags).toEqual([])
	})

	test("a member with no verdict still gets a digest row", async () => {
		if (!reachable) return
		await seed([
			{
				id: "q1",
				userId: "u-quiet",
				username: "quiet",
				channel: "c1",
				minutes: 3,
			},
		])
		const digests = await collectDayDigest(db(), { day: DAY, guildId: GUILD })
		expect(digests).toHaveLength(1)
		const quiet = digests[0]
		expect(quiet?.messageCount).toBe(1)
		// Not judged is not "clean": every outcome counter stays 0.
		expect(quiet?.cleanCount).toBe(0)
		expect(quiet?.deletedCount).toBe(0)
		expect(quiet?.errorCount).toBe(0)
	})

	test("a message outside the local day is not counted", async () => {
		if (!reachable) return
		await seed([
			{
				id: "r1",
				userId: "u-edge",
				username: "edge",
				channel: "c1",
				minutes: 0,
				verdict: { status: "clean" },
			},
		])
		// One millisecond before the day starts and one at its end: both are
		// outside `[start, end)`. An off-by-one here silently attributes
		// yesterday's last message to today.
		const bounds = dayBounds(DAY)
		if (!pool) return
		await pool.query("UPDATE messages SET created_at = $1 WHERE id = 'r1'", [
			bounds.start - 1,
		])
		expect(await collectDayDigest(db(), { day: DAY, guildId: GUILD })).toEqual(
			[],
		)
		await pool.query("UPDATE messages SET created_at = $1 WHERE id = 'r1'", [
			bounds.end,
		])
		expect(await collectDayDigest(db(), { day: DAY, guildId: GUILD })).toEqual(
			[],
		)
		await pool.query("UPDATE messages SET created_at = $1 WHERE id = 'r1'", [
			bounds.start,
		])
		expect(
			await collectDayDigest(db(), { day: DAY, guildId: GUILD }),
		).toHaveLength(1)
	})

	test("another guild's messages are excluded", async () => {
		if (!reachable) return
		await seed([
			{
				id: "s1",
				userId: "u-asep",
				username: "asep",
				channel: "c1",
				minutes: 0,
				verdict: { status: "clean" },
			},
		])
		if (!pool) return
		await pool.query(
			"UPDATE messages SET guild_id = 'other-guild' WHERE id = 's1'",
		)
		expect(await collectDayDigest(db(), { day: DAY, guildId: GUILD })).toEqual(
			[],
		)
	})
})

describe("saveSummary", () => {
	test("a re-run corrects the row instead of adding a second one", async () => {
		if (!reachable) return
		await seed([
			{
				id: "t1",
				userId: "u-asep",
				username: "asep",
				channel: "c1",
				minutes: 0,
				verdict: { status: "deleted", categories: ["spam"] },
			},
		])
		const [digest] = await collectDayDigest(db(), { day: DAY, guildId: GUILD })
		expect(digest).toBeDefined()
		if (!digest || !pool) return
		await saveSummary(db(), { digest, summary: "first", model: "m1" })
		await saveSummary(db(), { digest, summary: "second", model: "m2" })
		const rows = await pool.query(
			"SELECT summary, model FROM user_daily_summaries WHERE user_id = 'u-asep'",
		)
		expect(rows.rowCount).toBe(1)
		expect(rows.rows[0]).toEqual({ summary: "second", model: "m2" })
	})

	test("the stored row is readable through the repository", async () => {
		if (!reachable) return
		await seed([
			{
				id: "v1",
				userId: "u-asep",
				username: "asep",
				channel: "c1",
				minutes: 0,
				verdict: {
					status: "deleted",
					categories: ["spam", "judi"],
					flags: ["link"],
				},
			},
		])
		const [digest] = await collectDayDigest(db(), { day: DAY, guildId: GUILD })
		if (!digest) return
		await saveSummary(db(), {
			digest,
			summary: "Satu pesan dihapus.",
			model: "m1",
		})
		const repository = new UserSummaryRepository(db())
		const summaries = await repository.latest({
			userId: "u-asep",
			guildId: GUILD,
			limit: 7,
		})
		expect(summaries).toHaveLength(1)
		expect(summaries[0]).toMatchObject({
			userId: "u-asep",
			guildId: GUILD,
			day: DAY,
			summary: "Satu pesan dihapus.",
			messageCount: 1,
			deletedCount: 1,
			// Both labels appear once, so the ranking falls back to alphabetical:
			// equal counts must not be ordered by however Postgres happened to
			// return them.
			topCategories: ["judi", "spam"],
			model: "m1",
		})
		// The set the scheduler uses to skip finished members must agree.
		const done = await repository.summarisedUserIds({
			day: DAY,
			guildId: GUILD,
		})
		expect([...done]).toEqual(["u-asep"])
		const status = await repository.status()
		expect(status).toEqual({ newestDay: DAY, rows: 1, users: 1 })
	})
})
