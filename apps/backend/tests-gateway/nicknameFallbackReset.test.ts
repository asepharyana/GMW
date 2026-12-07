/**
 * A cleared server nickname does not clear what everyone sees.
 *
 * Production: user 448859881295052804 asked "banh kok tes e2e lama yah" in a
 * clean channel. The verdict was `deleted` / `offensive_nickname`, the message
 * was correctly kept, and the nickname reset ran — `moderation_actions` shows
 * `reset_nickname` / `executed` six separate times for that member.
 *
 * The name never changed. Their Discord profile is:
 *
 *   username:  "iqbalnetwork."
 *   globalName: "DICKYNSON."      ← what everyone actually sees
 *
 * `setNickname(null)` removes the SERVER nickname, and Discord then renders the
 * member by `globalName`. The follow-up guard only asked the model about
 * `user.username` — "iqbalnetwork.", which is clean — so it concluded the name
 * was now fine and returned `outcome: "reset"`. The enforcer logged success and
 * the offending word stayed on screen, six times in a row.
 *
 * The guard must check every name Discord could fall back to, in the order it
 * shows them.
 */

import { describe, expect, test } from "vitest"
import {
	displayNameFallbacks,
	firstOffensiveName,
} from "../src/plugins/ai-moderation/index.js"

describe("displayNameFallbacks", () => {
	test("checks the global display name BEFORE the username", () => {
		// The exact production shape. globalName is what Discord renders, so it
		// must be first or the check asks about a name nobody sees.
		expect(
			displayNameFallbacks({
				user: { globalName: "DICKYNSON.", username: "iqbalnetwork." },
			}),
		).toEqual(["DICKYNSON.", "iqbalnetwork."])
	})

	test("includes the resolved displayName", () => {
		expect(
			displayNameFallbacks({
				user: { globalName: "DICKYNSON.", username: "iqbalnetwork." },
				displayName: "DICKYNSON.",
			}),
		).toEqual(["DICKYNSON.", "iqbalnetwork."])
	})

	test("a member with only a username still yields one name", () => {
		expect(
			displayNameFallbacks({ user: { globalName: null, username: "bob" } }),
		).toEqual(["bob"])
	})

	test("deduplicates so one name is not asked about twice", () => {
		expect(
			displayNameFallbacks({
				user: { globalName: "same", username: "same" },
				displayName: "same",
			}),
		).toEqual(["same"])
	})

	test("drops empty and whitespace-only names", () => {
		expect(
			displayNameFallbacks({
				user: { globalName: "", username: "   " },
				displayName: null,
			}),
		).toEqual([])
	})

	test("survives a member with no user object", () => {
		expect(displayNameFallbacks({ displayName: "x" })).toEqual(["x"])
	})
})

describe("firstOffensiveName", () => {
	test("the production case: an offensive globalName is found", async () => {
		// The regression in one line. With the old code the list was
		// ["iqbalnetwork."] and this returned null.
		const asked: string[] = []
		const found = await firstOffensiveName(
			displayNameFallbacks({
				user: { globalName: "DICKYNSON.", username: "iqbalnetwork." },
			}),
			async (name) => {
				asked.push(name)
				return name.includes("DICK")
			},
		)
		expect(found).toBe("DICKYNSON.")
		// Stopped at the first hit — no wasted call on the clean username.
		expect(asked).toEqual(["DICKYNSON."])
	})

	test("returns null when every fallback is clean", async () => {
		expect(
			await firstOffensiveName(["iqbalnetwork.", "Iqbal"], async () => false),
		).toBeNull()
	})

	test("finds an offensive name that is not the first", async () => {
		expect(
			await firstOffensiveName(["clean", "DICKYNSON."], async (n) =>
				n.includes("DICK"),
			),
		).toBe("DICKYNSON.")
	})

	test("an empty list asks nothing", async () => {
		let calls = 0
		expect(
			await firstOffensiveName([], async () => {
				calls++
				return true
			}),
		).toBeNull()
		expect(calls).toBe(0)
	})
})
