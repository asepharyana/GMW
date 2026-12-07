import { describe, expect, it } from "vitest"
import {
	buildLeaderboards,
	type ChannelLeaderboardAggregate,
	type UserLeaderboardAggregate,
} from "../src/plugins/dashboard/index.js"

/**
 * The dashboard's leaderboards are the only place the app names individual
 * members, so a wrong reduction here is a wrong accusation shown to the guild.
 *
 * The counting moved into SQL because the JS reduction read the whole
 * `messages` table — 39.5k rows of ~1.7 KB JSON — and OOM-aborted the process,
 * which is what made `/ws` return 502. What remains here is the presentation
 * contract: merge nothing, resolve the channel name, filter clean senders out
 * of the offender list, and coerce the bigint counts pg hands back as strings.
 */

const meta = (channelName?: string) =>
	channelName === undefined
		? null
		: JSON.stringify({ channel: { channelName } })

function user(
	over: Partial<UserLeaderboardAggregate> & { user_id: string },
): UserLeaderboardAggregate {
	return {
		username: over.user_id,
		total: 1,
		deleted: 0,
		...over,
	}
}

function channel(
	over: Partial<ChannelLeaderboardAggregate> & { channel_id: string },
): ChannelLeaderboardAggregate {
	return {
		metadata: meta("general"),
		total: 1,
		deleted: 0,
		...over,
	}
}

describe("buildLeaderboards", () => {
	it("keeps the single row the query aggregated per member", () => {
		const { most_active } = buildLeaderboards(
			[user({ user_id: "u1", username: "new_name", total: 3 })],
			[],
			10,
		)

		expect(most_active).toHaveLength(1)
		expect(most_active[0]).toMatchObject({
			user_id: "u1",
			username: "new_name",
			total: 3,
		})
	})

	it("keeps a member with no stored username, labelled by id", () => {
		const { most_active } = buildLeaderboards(
			[user({ user_id: "u9", username: null })],
			[],
			10,
		)

		expect(most_active[0]).toMatchObject({ user_id: "u9", username: "u9" })
	})

	it("ranks offenders by deletions and leaves clean senders out", () => {
		const { top_offenders } = buildLeaderboards(
			[
				user({ user_id: "chatty", total: 3, deleted: 0 }),
				user({ user_id: "rude", total: 3, deleted: 2 }),
				user({ user_id: "loud", total: 1, deleted: 1 }),
			],
			[],
			10,
		)

		expect(top_offenders.map((u) => [u.user_id, u.deleted, u.total])).toEqual([
			["rude", 2, 3],
			["loud", 1, 1],
		])
	})

	it("ranks activity by volume, not by deletions", () => {
		const { most_active } = buildLeaderboards(
			[
				user({ user_id: "chatty", total: 3 }),
				user({ user_id: "rude", total: 1, deleted: 1 }),
			],
			[],
			10,
		)

		expect(most_active.map((u) => [u.user_id, u.total])).toEqual([
			["chatty", 3],
			["rude", 1],
		])
	})

	it("counts a hand-delete as clean when the verdict says clean", () => {
		const { top_offenders } = buildLeaderboards(
			[user({ user_id: "u1", total: 1, deleted: 0 })],
			[],
			10,
		)

		expect(top_offenders).toEqual([])
	})

	it("resolves the channel name from the metadata the query kept", () => {
		const { problem_channels } = buildLeaderboards(
			[],
			[
				channel({
					channel_id: "c1",
					metadata: meta("general"),
					total: 2,
					deleted: 2,
				}),
			],
			10,
		)

		expect(problem_channels).toEqual([
			{ channel_id: "c1", channel_name: "general", total: 2, deleted: 2 },
		])
	})

	it("falls back to the channel id when no row ever carried a name", () => {
		const { problem_channels } = buildLeaderboards(
			[],
			[channel({ channel_id: "c7", metadata: null, deleted: 1 })],
			10,
		)

		expect(problem_channels[0]?.channel_name).toBe("c7")
	})

	it("coerces the bigint counts pg hands back as strings", () => {
		const { most_active } = buildLeaderboards(
			[
				user({
					user_id: "u1",
					total: "3" as unknown as number,
					deleted: "1" as unknown as number,
				}),
			],
			[],
			10,
		)

		expect(most_active[0]).toMatchObject({ total: 3 })
	})

	it("respects the limit without reordering", () => {
		const { most_active } = buildLeaderboards(
			[
				user({ user_id: "a", total: 3 }),
				user({ user_id: "b", total: 2 }),
				user({ user_id: "c", total: 1 }),
			],
			[],
			2,
		)

		expect(most_active.map((u) => u.user_id)).toEqual(["a", "b"])
	})
})
