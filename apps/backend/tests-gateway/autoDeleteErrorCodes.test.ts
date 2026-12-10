import { describe, expect, it } from "vitest"

import {
	isAlreadyDeletedError,
	nextAutoDeleteState,
} from "../src/plugins/ai-moderation/index.js"

/**
 * The delete path used to record Discord's MESSAGE_ID_NOT_FOUND as a failure,
 * which put a permanent stream of red "failed" rows in the dashboard for
 * deletes that had already happened — a human moderator, another bot, or
 * Discord's own retention removed the message first.
 *
 * In production, 7 of 20 failing attempts were messages that really were gone
 * (their messages.deleted_at was set) yet recorded as status='failed'.
 */
describe("isAlreadyDeletedError", () => {
	it("treats Discord's numeric unknown-message codes as already gone", () => {
		for (const code of [10008, 10003, 404]) {
			expect(isAlreadyDeletedError({ code })).toBe(true)
			expect(isAlreadyDeletedError({ code: String(code) })).toBe(true)
		}
	})

	it("treats MESSAGE_ID_NOT_FOUND as already gone", () => {
		expect(isAlreadyDeletedError({ code: "MESSAGE_ID_NOT_FOUND" })).toBe(true)
		expect(isAlreadyDeletedError({ code: "MESSAGE_ID_NOT_FOUND_TYPE" })).toBe(
			true,
		)
	})

	it("reads the code out of the nested discord.js error shape", () => {
		// discord.js-selfbot-v13 wraps the REST error one level down.
		expect(
			isAlreadyDeletedError({
				name: "DiscordAPIError",
				code: "MESSAGE_ID_NOT_FOUND",
				message: "Unknown Message",
			}),
		).toBe(true)
	})

	it("does not swallow real failures", () => {
		// 50013 Missing Permissions is a genuine failure: the account should be
		// fixed, not silently reported as a successful delete.
		expect(isAlreadyDeletedError({ code: 50001 })).toBe(false)
		expect(isAlreadyDeletedError({ code: "50001" })).toBe(false)
		expect(isAlreadyDeletedError({ code: 50013 })).toBe(false)
		expect(isAlreadyDeletedError({ code: "50013" })).toBe(false)
		expect(isAlreadyDeletedError({ code: 30003 })).toBe(false)
	})

	it("returns false for a non-error value instead of throwing", () => {
		expect(isAlreadyDeletedError(undefined)).toBe(false)
		expect(isAlreadyDeletedError(null)).toBe(false)
		expect(isAlreadyDeletedError("some string")).toBe(false)
	})
})

/**
 * A channel deleted in Discord is permanent: the message it held is gone and no
 * later attempt can reach it. It used to be classified retryable, so the
 * enforcer claimed the same rows every 900s, burned a Discord fetch per row per
 * tick, and the retry counter — in memory only — reset on every restart, which
 * made the cycle unbounded. In production that was 21 rows across 13 deleted
 * channels, re-fetched on every boot.
 */
describe("channel resolution outcomes", () => {
	it("settles a permanently missing channel instead of retrying it", () => {
		const result = {
			deleted: false,
			skipped: true,
			reason: "channel_not_found",
		}
		// Permanent: `done` on the first attempt, never `pending`, and the cap is
		// irrelevant because no attempt count can make a deleted channel return.
		expect(nextAutoDeleteState(result, 1, 5)).toBe("done")
		expect(nextAutoDeleteState(result, 5, 5)).toBe("done")
	})

	it("still retries a transient channel fetch failure", () => {
		const result = {
			deleted: false,
			skipped: false,
			reason: "error",
			retryable: true,
		}
		expect(nextAutoDeleteState(result, 1, 5)).toBe("pending")
		expect(nextAutoDeleteState(result, 5, 5)).toBe("failed")
	})

	it("does not treat a missing guild as permanent", () => {
		// The guild cache is cold at boot and fills in a moment later; a guild
		// that is merely not yet cached must not settle to `done`.
		expect(
			nextAutoDeleteState(
				{ deleted: false, skipped: true, reason: "guild_not_found" },
				1,
				5,
			),
		).toBe("pending")
	})

	it("does not treat an unsupported channel as retryable", () => {
		// No messages API means the channel type can never support deletion.
		expect(
			nextAutoDeleteState(
				{ deleted: false, skipped: true, reason: "unsupported_channel" },
				1,
				5,
			),
		).toBe("done")
	})
})
