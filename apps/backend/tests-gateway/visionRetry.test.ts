/**
 * A vision call that fails once must be retried, not recorded as "no
 * description".
 *
 * Production: `fetch failed` downloading one Discord CDN image. The SDK's
 * download is the fragile part and the URL stays valid, so the same request a
 * moment later succeeds — verified against the real CDN before this landed.
 * Without the retry the message is judged with an explicit "unreadable"
 * marker, which is honest but loses a violation that was right there.
 */

import { expect, test, vi } from "vitest"
import {
	describeMediaForTest,
	type LlmGateway,
	type LlmRequest,
	type MediaItem,
	MediaVisionCacheService,
} from "../src/plugins/ai-moderation/index.js"

/** No database: the cache service tolerates a null pool. */
function cache(): MediaVisionCacheService {
	return new MediaVisionCacheService()
}

function image(url: string): MediaItem {
	return { url, fingerprint: `fp:${url}` }
}

test("a transient vision failure is retried and the description is kept", async () => {
	let calls = 0
	const gateway: LlmGateway = {
		modelLabel: "flaky",
		async complete(_req: LlmRequest) {
			calls += 1
			if (calls === 1) throw new Error("Failed to download ...: fetch failed")
			return "Wajah karakter anime."
		},
	}

	const out = await describeMediaForTest(
		gateway,
		[image("https://cdn.example/a.png")],
		5_000,
		cache(),
	)

	expect(calls).toBe(2)
	expect(out).toContain("Wajah karakter anime.")
})

test("a permanently broken image does not retry forever", async () => {
	let calls = 0
	const gateway: LlmGateway = {
		modelLabel: "dead",
		async complete() {
			calls += 1
			throw new Error("404")
		},
	}

	const out = await describeMediaForTest(
		gateway,
		[image("https://cdn.example/dead.png")],
		5_000,
		cache(),
	)

	// Exactly two attempts: one retry, then give up so the batch is not held.
	expect(calls).toBe(2)
	// And no description, which is what makes the caller emit the explicit
	// `unavailable` marker instead of a silent clean.
	expect(out).toBe("")
})
