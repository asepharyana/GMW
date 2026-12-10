import type { Client } from "discord.js-selfbot-v13"
import type { SQL } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { afterEach, expect, test, vi } from "vitest"

const boundary = vi.hoisted(() => ({
	execute: vi.fn(),
	deleted: vi.fn(async () => {}),
	audit: vi.fn(async () => {}),
}))
vi.mock("../src/core/database/drizzle.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/core/database/drizzle.js")>()),
	getDatabase: () => ({ execute: boundary.execute }),
}))
vi.mock("../src/plugins/message-capture/index.js", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("../src/plugins/message-capture/index.js")
	>()),
	messageStore: {
		updateMessageAsDeleted: boundary.deleted,
		createModerationAction: boundary.audit,
	},
}))
const { startAutoDeleteEnforcer, stopAutoDeleteEnforcer } = await import(
	"../src/plugins/ai-moderation/index.js"
)
afterEach(async () => {
	await stopAutoDeleteEnforcer()
	vi.useRealTimers()
	vi.clearAllMocks()
})

test.for(["transient", "permanent", "exhausted"])(
	"scheduler persists the correct outcome for a %s Discord failure",
	async (mode) => {
		vi.useFakeTimers()
		let state = "pending"
		const states: string[] = []
		// The real database carries `auto_delete_attempts` on the row, and the
		// scheduler reads it back from the claim. A fixture that omits it would
		// report every attempt as the first one, so the retry cap could never be
		// reached — which is exactly the bug this column exists to fix. Model the
		// stored value here instead of leaving it undefined.
		let persistedAttempts = 0
		boundary.execute.mockImplementation(async (query: SQL) => {
			const compiled = new PgDialect().sqlToQuery(query)
			if (compiled.sql.includes("WITH candidates")) {
				if (state !== "pending") return { rows: [] }
				state = "claimed"
				return {
					rows: [
						{
							message_id: "m",
							status: "deleted",
							confidence: 0.99,
							score: 0.8,
							categories: ["harassment"],
							flags: ["harassment"],
							guild_id: "g",
							channel_id: "c",
							user_id: "u",
							content: "dasar goblok lu",
							username: "user",
							metadata: null,
							auto_delete_attempts: persistedAttempts,
						},
					],
				}
			}
			if (compiled.sql.includes("WHERE message_id =")) {
				state = String(compiled.params[0])
				states.push(state)
				// params: [state, claimedAt, attempts, messageId, ...]
				if (compiled.sql.includes("auto_delete_attempts")) {
					persistedAttempts = Number(compiled.params[2])
				}
			}
			return { rows: [], rowCount: 0 }
		})
		let calls = 0
		const remove = vi.fn(async () => {})
		const fetch = vi.fn(async () => {
			calls++
			if (mode === "permanent")
				throw Object.assign(new Error("permissions"), { code: 50013 })
			if (mode === "exhausted" || calls === 1)
				throw Object.assign(new Error("network reset"), { code: "ECONNRESET" })
			return { delete: remove }
		})
		const channel = {
			messages: { fetch },
			permissionsFor: () => ({ has: () => true }),
		}
		const guild = {
			channels: { cache: new Map([["c", channel]]) },
			members: { fetch: async () => ({}) },
		}
		const client = {
			user: { id: "self" },
			guilds: { cache: new Map([["g", guild]]) },
		} as unknown as Client
		startAutoDeleteEnforcer(client)
		await vi.advanceTimersByTimeAsync(5000)
		expect(states).toEqual([mode === "permanent" ? "failed" : "pending"])
		await vi.advanceTimersByTimeAsync(25000)
		expect(state).toBe(mode === "transient" ? "done" : "failed")
		expect(fetch).toHaveBeenCalledTimes(
			mode === "transient" ? 2 : mode === "exhausted" ? 5 : 1,
		)
		expect(remove).toHaveBeenCalledTimes(mode === "transient" ? 1 : 0)
	},
)
