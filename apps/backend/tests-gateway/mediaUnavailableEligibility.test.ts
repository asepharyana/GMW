/**
 * An unreadable attachment must never authorise a deletion.
 *
 * Production: the vision alias had no credentials in 9router, so every image
 * message was described by nothing at all and came back `clean`. The inverse
 * is just as possible — a model handed "this image cannot be read" can guess a
 * violation — and a deletion on evidence that does not exist is unrecoverable.
 *
 * The gate is deliberately narrow: the flag AND a body with no real text. A
 * message that says something abusive in words has real evidence and must
 * still be deletable, so this must not become "images are never moderated".
 */

import { describe, expect, test } from "vitest"
import { isEligibleForAutoDelete } from "../src/plugins/ai-moderation/index.js"

const msg = (over: Record<string, unknown> = {}) => ({
	id: "1",
	guild_id: "g",
	channel_id: "c",
	thread_id: null,
	user_id: "u",
	username: "someone",
	content: "",
	created_at: String(Date.now()),
	metadata: null,
	deleted_at: null,
	...over,
})

const verdict = (over: Record<string, unknown> = {}) => ({
	message_id: "1",
	status: "deleted",
	reason: "Konten melanggar",
	confidence: 0.95,
	score: 0.9,
	categories: ["nsfw"],
	flags: [] as string[],
	analysis: "Gambar melanggar.",
	created_at: String(Date.now()),
	...over,
})

describe("media_unavailable is an evidence gate, not a verdict", () => {
	test("an unreadable image with no text cannot be deleted", () => {
		expect(
			isEligibleForAutoDelete(
				msg({ content: "[Attachment: a.png]" }),
				verdict({ flags: ["media_unavailable"] }),
			),
		).toBe(false)
	})

	test("an empty body with the flag cannot be deleted either", () => {
		expect(
			isEligibleForAutoDelete(
				msg({ content: "" }),
				verdict({ flags: ["media_unavailable"] }),
			),
		).toBe(false)
	})

	test("the flag alongside REAL text evidence still deletes", () => {
		// The text is judgeable on its own, so the unreadable image does not
		// shield an abusive message.
		expect(
			isEligibleForAutoDelete(
				msg({ content: "dasar goblok lu, [Attachment: a.png]" }),
				verdict({ flags: ["media_unavailable"], categories: ["harassment"] }),
			),
		).toBe(true)
	})

	test("without the flag the gate does not fire", () => {
		// A described image that is a violation is a normal deletion.
		expect(
			isEligibleForAutoDelete(
				msg({ content: "[Attachment: a.png]" }),
				verdict({ flags: [] }),
			),
		).toBe(true)
	})
})

describe("direct media links use verified visual evidence", () => {
	const content = "https://cdn.discordapp.com/attachments/1/2/image.gif"
	test("allows a linked GIF violation after successful vision", () => {
		expect(
			isEligibleForAutoDelete(
				msg({ content }),
				verdict({ flags: ["linked_media_analyzed"] }),
			),
		).toBe(true)
	})
	test("keeps an unreadable GIF and an unresolved page protected", () => {
		expect(
			isEligibleForAutoDelete(
				msg({ content }),
				verdict({ flags: ["media_unavailable"] }),
			),
		).toBe(false)
		expect(
			isEligibleForAutoDelete(
				msg({ content: "https://example.com/page" }),
				verdict({ flags: ["linked_media_analyzed"] }),
			),
		).toBe(false)
	})
})
