import type { Client } from "discord.js-selfbot-v13"
import { drizzle } from "drizzle-orm/node-postgres"
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest"
import * as schema from "../src/core/database/schema.js"
import { type IsolatedPool, tryCreateIsolatedPool } from "./isolated-pool.js"
import { nicknameFixtureVerdict } from "./nicknameFixture.js"

const boundary = vi.hoisted(() => ({ db: null as unknown }))
vi.mock("../src/core/database/drizzle.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/core/database/drizzle.js")>()),
	getDatabase: () => boundary.db,
}))
const {
	ModerationWorker,
	claimUnenforced,
	attemptAutoDeleteFlaggedMessage,
	nextAutoDeleteState,
	startAutoDeleteEnforcer,
	stopAutoDeleteEnforcer,
} = await import("../src/plugins/ai-moderation/index.js")
const { MessagesCrud } = await import("../src/plugins/message-capture/index.js")
let isolation: IsolatedPool | null = null
let serial = 0
beforeAll(async () => {
	isolation = await tryCreateIsolatedPool("enforcement_snapshot")
	if (!isolation) return
	await isolation.pool.query(
		"CREATE TABLE moderation_actions (LIKE public.moderation_actions INCLUDING ALL)",
	)
	boundary.db = drizzle(isolation.pool, { schema })
})
afterAll(async () => {
	await isolation?.cleanup()
})
beforeEach(async () => {
	if (isolation)
		await isolation.pool.query(
			"TRUNCATE messages, verdicts, analysis_attempts, attachments, moderation_actions",
		)
})

async function judge(
	categories = ["harassment"],
	content = "dasar goblok lu",
	metadata: unknown = null,
) {
	const pool = isolation!.pool
	serial++
	await pool.query(
		`INSERT INTO messages(id,guild_id,channel_id,user_id,username,content,metadata,created_at,ai_status,ready_for_work_at)
    VALUES('m','g','c',$1,'user',$2,$3,1,'pending',0)`,
		["u" + serial, content, metadata ? JSON.stringify(metadata) : null],
	)
	// `offensive_nickname` is a NAME violation, so it belongs to the nickname
	// lane — the message lane may not carry it. `mergeAnalysisResults` strips
	// name-only categories from the message verdict and treats a message that
	// is then left with no categories as unanswered, so a fixture that returned
	// `deleted`/`["offensive_nickname"]` from the message lane would leave the
	// message unjudged and requeued instead of settling the verdict these tests
	// need. Split the answer the way the worker now asks for it.
	const nameViolation = categories.includes("offensive_nickname")
	const bodyCategories = categories.filter((c) => c !== "offensive_nickname")
	const worker = new ModerationWorker(
		pool,
		{
			complete: async (req) => {
				const nickname = nicknameFixtureVerdict(req, {
					deleted: nameViolation,
				})
				if (nickname !== null) return nickname
				return JSON.stringify({
					results: [
						{
							message_id: "m",
							status: bodyCategories.length > 0 ? "deleted" : "clean",
							categories: bodyCategories,
							flags: bodyCategories,
							confidence: 0.99,
							score: bodyCategories.length > 0 ? 0.6 : 0,
							analysis: "Pelanggaran pada bukti yang terlihat.",
						},
					],
				})
			},
		},
		{ contextWindow: 0 },
	)
	await worker.runOnce()
	return worker
}
function input(row: Awaited<ReturnType<typeof claimUnenforced>>[number]) {
	return {
		id: row.message_id,
		guild_id: row.guild_id,
		channel_id: row.channel_id,
		user_id: row.user_id,
		content: row.edited_content ?? row.content,
		edited_content: row.edited_content,
		metadata: row.metadata,
		enforcementVersion: row.enforcement_version,
		enforcementClaimedAt: row.auto_delete_claimed_at,
		deleted_at: row.deleted_at,
	}
}
function fakeClient(
	content = "dasar goblok lu",
	setNickname = vi.fn(async () => {}),
) {
	const remove = vi.fn(async () => {})
	const fetch = vi.fn(async () => ({ content, delete: remove }))
	const member = { manageable: true, setNickname, user: { username: "" } }
	const guild = {
		channels: {
			cache: new Map([
				[
					"c",
					{ permissionsFor: () => ({ has: () => true }), messages: { fetch } },
				],
			]),
		},
		members: { fetch: async () => member },
	}
	return {
		client: {
			user: { id: "self" },
			guilds: { cache: new Map([["g", guild]]) },
		} as unknown as Client,
		remove,
		fetch,
	}
}

/**
 * A client whose channel cache is cold and whose channel fetch fails. The
 * message fetch must never be reached: without a channel there is nothing to
 * delete through.
 */
function fakeClientWithChannelFetchError(error: unknown) {
	const messageFetch = vi.fn(async () => ({
		content: "dasar goblok lu",
		delete: vi.fn(async () => {}),
	}))
	const channelFetch = vi.fn(async () => {
		throw error
	})
	const member = {
		manageable: true,
		setNickname: vi.fn(),
		user: { username: "" },
	}
	const guild = {
		channels: { cache: new Map(), fetch: channelFetch },
		members: { fetch: async () => member },
	}
	return {
		client: {
			user: { id: "self" },
			guilds: { cache: new Map([["g", guild]]) },
		} as unknown as Client,
		channelFetch,
		messageFetch,
	}
}

test("an edit after claim invalidates deletion before Discord is touched", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const [row] = await claimUnenforced(1, boundary.db as never)
	await new MessagesCrud(boundary.db as never).updateMessageAsEdited(
		"m",
		"halo",
		Date.now(),
	)
	const { client, remove, fetch } = fakeClient()
	const result = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(result.reason).toBe("stale_verdict")
	expect(fetch).not.toHaveBeenCalled()
	expect(remove).not.toHaveBeenCalled()
})

test("an edit during the Discord fetch invalidates deletion at the final database check", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const [row] = await claimUnenforced(1, boundary.db as never)
	const { client, remove, fetch } = fakeClient()
	fetch.mockImplementationOnce(async () => {
		await new MessagesCrud(boundary.db as never).updateMessageAsEdited(
			"m",
			"halo",
			Date.now(),
		)
		return { content: "dasar goblok lu", delete: remove }
	})
	const result = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(result.reason).toBe("stale_verdict")
	expect(remove).not.toHaveBeenCalled()
})

test("fresh Discord text protects an edit whose gateway event has not yet been stored", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const [row] = await claimUnenforced(1, boundary.db as never)
	const { client, remove, fetch } = fakeClient("halo")
	const result = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(result.reason).toBe("stale_verdict")
	expect(fetch).toHaveBeenCalledWith("m", { force: true })
	expect(remove).not.toHaveBeenCalled()
})

test("a changed verdict invalidates an already claimed snapshot", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const [row] = await claimUnenforced(1, boundary.db as never)
	await isolation.pool.query(
		"UPDATE verdicts SET status='clean',updated_at=updated_at+1 WHERE message_id='m'",
	)
	const { client, remove } = fakeClient()
	expect(
		(await attemptAutoDeleteFlaggedMessage(client, input(row), row)).reason,
	).toBe("stale_verdict")
	expect(remove).not.toHaveBeenCalled()
})

test("a category change reopens a settled verdict even when status and score stay unchanged", async (context) => {
	if (!isolation) return context.skip()
	// Seed a settled, NAME-only verdict directly rather than through `judge()`.
	// The name lane is cached per member, so a worker run that flags the name
	// would leave that decision in `nickname_analysis_cache` and the second pass
	// below would inherit it — the assertion would then be about cache reuse,
	// not about a category change reopening a settled verdict.
	serial++
	await isolation.pool.query(
		`INSERT INTO messages(id,guild_id,channel_id,user_id,username,content,metadata,created_at,ai_status,ready_for_work_at)
    VALUES('m','g','c',$1,'user','halo',NULL,1,'pending',0)`,
		["u" + serial],
	)
	await isolation.pool.query(
		`INSERT INTO verdicts(message_id,status,reason,confidence,score,categories,flags,analysis,evidence,auto_delete_state)
     VALUES('m','deleted','nickname',0.99,0.6,ARRAY['offensive_nickname'],ARRAY['offensive_nickname'],'Nama lama.','{}','done')`,
	)
	await new MessagesCrud(boundary.db as never).updateMessageAsEdited(
		"m",
		"dasar goblok lu",
		Date.now(),
	)
	const worker = new ModerationWorker(
		isolation.pool,
		{
			complete: async (req) => {
				const nickname = nicknameFixtureVerdict(req)
				if (nickname !== null) return nickname
				return JSON.stringify({
					results: [
						{
							message_id: "m",
							status: "deleted",
							score: 0.6,
							confidence: 0.99,
							categories: ["harassment"],
							flags: ["harassment"],
							analysis: "Hinaan langsung.",
						},
					],
				})
			},
		},
		{ contextWindow: 0 },
	)
	await worker.runOnce()
	const rows = await claimUnenforced(1, boundary.db as never)
	expect(rows).toHaveLength(1)
	expect(rows[0].categories).toEqual(["harassment"])
})

test("a nickname network failure retries and later succeeds", async (context) => {
	if (!isolation) return context.skip()
	await judge(["offensive_nickname"], "halo", {
		member: { nickname: "adit cuking", displayName: "adit cuking" },
	})
	const [row] = await claimUnenforced(1, boundary.db as never)
	const setNickname = vi
		.fn()
		.mockRejectedValueOnce(
			Object.assign(new Error("network reset"), { code: "ECONNRESET" }),
		)
		.mockResolvedValue(undefined)
	const { client } = fakeClient("halo", setNickname)
	const first = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(first.reason).toBe("nickname_reset_failed")
	expect(nextAutoDeleteState(first, 1, 5)).toBe("pending")
	expect(nextAutoDeleteState(first, 5, 5)).toBe("failed")
	const second = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(nextAutoDeleteState(second, 2, 5)).toBe("done")
	expect(setNickname).toHaveBeenCalledTimes(2)
})

test("a failed nickname remains claimable after a combined violation's message is deleted", async (context) => {
	if (!isolation) return context.skip()
	await judge(["offensive_nickname", "harassment"], "dasar goblok lu", {
		member: { nickname: "adit cuking", displayName: "adit cuking" },
	})
	const [row] = await claimUnenforced(1, boundary.db as never)
	const setNickname = vi
		.fn()
		.mockRejectedValueOnce(
			Object.assign(new Error("network reset"), { code: "ECONNRESET" }),
		)
		.mockResolvedValue(undefined)
	const { client, remove } = fakeClient("dasar goblok lu", setNickname)
	const first = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(first.deleted).toBe(true)
	expect(first.nicknameFailed).toBe(true)
	expect(nextAutoDeleteState(first, 1, 5)).toBe("pending")
	await isolation.pool.query("UPDATE verdicts SET auto_delete_state='pending'")
	const [retry] = await claimUnenforced(1, boundary.db as never)
	expect(retry.deleted_at).not.toBeNull()
	const second = await attemptAutoDeleteFlaggedMessage(
		client,
		input(retry),
		retry,
	)
	expect(nextAutoDeleteState(second, 2, 5)).toBe("done")
	expect(setNickname).toHaveBeenCalledTimes(2)
	expect(remove).toHaveBeenCalledTimes(1)
})

test("an old scheduler cannot settle a verdict that changed during Discord fetch", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const { client, remove, fetch } = fakeClient()
	fetch.mockImplementationOnce(async () => {
		await isolation!.pool.query(
			"UPDATE verdicts SET categories=ARRAY['nsfw'], flags=ARRAY['nsfw'], updated_at=updated_at+1, auto_delete_state=NULL, auto_delete_claimed_at=NULL WHERE message_id='m'",
		)
		return { content: "dasar goblok lu", delete: remove }
	})
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
	try {
		startAutoDeleteEnforcer(client)
		await vi.advanceTimersByTimeAsync(5000)
		await stopAutoDeleteEnforcer()
		const { rows } = await isolation.pool.query(
			"SELECT auto_delete_state, categories FROM verdicts WHERE message_id='m'",
		)
		expect(rows[0].auto_delete_state).toBeNull()
		expect(rows[0].categories).toEqual(["nsfw"])
		expect(remove).not.toHaveBeenCalled()
	} finally {
		await stopAutoDeleteEnforcer()
		vi.useRealTimers()
	}
})

test("failed enforcement recovers automatically only after cooldown", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	await isolation.pool.query(
		"UPDATE verdicts SET auto_delete_state='failed', auto_delete_claimed_at=$1",
		[Date.now()],
	)
	expect(await claimUnenforced(1, boundary.db as never)).toHaveLength(0)
	await isolation.pool.query("UPDATE verdicts SET auto_delete_claimed_at=$1", [
		Date.now() - 900_001,
	])
	expect(await claimUnenforced(1, boundary.db as never)).toHaveLength(1)
	expect(await claimUnenforced(1, boundary.db as never)).toHaveLength(0)
})

/**
 * The regression this guards: a channel deleted in Discord (10003 Unknown
 * Channel) is permanent, but it was classified retryable. Every 900s the
 * enforcer re-claimed the row, spent a Discord fetch discovering the same
 * permanent fact, and the retry counter lived only in memory, so a restart
 * reset it. Production held 21 such rows across 13 deleted channels, each
 * re-fetched on every boot.
 */
test("a channel deleted in Discord settles instead of retrying forever", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const [row] = await claimUnenforced(1, boundary.db as never)
	const { client, channelFetch, messageFetch } =
		fakeClientWithChannelFetchError(
			Object.assign(new Error("Unknown Channel"), { code: 10003 }),
		)
	const result = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(result.reason).toBe("channel_not_found")
	expect(result.skipped).toBe(true)
	expect(channelFetch).toHaveBeenCalledTimes(1)
	// No channel means no message fetch: the old code still spent one per row.
	expect(messageFetch).not.toHaveBeenCalled()
	// Permanent on the first attempt, not after exhausting the retry cap.
	expect(nextAutoDeleteState(result, 1, 5)).toBe("done")
})

test("a transient channel fetch failure is retried, not settled", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const [row] = await claimUnenforced(1, boundary.db as never)
	const { client } = fakeClientWithChannelFetchError(
		Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
	)
	const result = await attemptAutoDeleteFlaggedMessage(client, input(row), row)
	expect(result.reason).toBe("error")
	expect(result.retryable).toBe(true)
	// The mirror of the bug above: a network blip must not be recorded as a
	// permanent channel deletion and silently abandoned.
	expect(nextAutoDeleteState(result, 1, 5)).toBe("pending")
})

/**
 * The retry budget has to be on the row, because the enforcer that holds it is
 * disposable. The old counter lived in a `Map`, which died with the process
 * while the claim query kept re-admitting `failed` rows — so a restart handed
 * every stuck row a fresh budget and the cap of 5 was unreachable.
 *
 * This asserts the persisted value directly: the claim hands it back, and a
 * second claim sees the increment, which is the only way a restart can be
 * survivable without the process holding any state.
 */
test("the enforcement attempt count is persisted on the verdict row", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	const first = await claimUnenforced(1, boundary.db as never)
	expect(first[0]?.auto_delete_attempts).toBe(0)

	await isolation.pool.query(
		"UPDATE verdicts SET auto_delete_state='pending', auto_delete_attempts=4 WHERE message_id='m'",
	)
	const second = await claimUnenforced(1, boundary.db as never)
	// The count survived a state transition and a fresh claim — no process
	// memory was involved in either read.
	expect(second[0]?.auto_delete_attempts).toBe(4)
})

/**
 * The other half of the cap: a row that has spent its budget must stop being
 * claimed. Persisting the count is useless if the claim query keeps admitting
 * the row, because the cost being paid is the Discord fetch the claim leads to.
 */
test("a failed verdict with no budget left is never claimed again", async (context) => {
	if (!isolation) return context.skip()
	await judge()
	// Past the cooldown, so the cooldown alone would admit it.
	const pastCooldown = Date.now() - 900_001
	await isolation.pool.query(
		"UPDATE verdicts SET auto_delete_state='failed', auto_delete_claimed_at=$1, auto_delete_attempts=5 WHERE message_id='m'",
		[pastCooldown],
	)
	expect(await claimUnenforced(1, boundary.db as never)).toHaveLength(0)

	// One attempt of budget left: the same row is admitted, which proves the
	// predicate is the attempt count and not something else about the row.
	await isolation.pool.query(
		"UPDATE verdicts SET auto_delete_state='failed', auto_delete_claimed_at=$1, auto_delete_attempts=4 WHERE message_id='m'",
		[pastCooldown],
	)
	expect(await claimUnenforced(1, boundary.db as never)).toHaveLength(1)
})
