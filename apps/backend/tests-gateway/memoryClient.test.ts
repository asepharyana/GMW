/**
 * The client's two load-bearing behaviours, both invisible in a happy-path
 * run: it must report a FAILURE differently from an empty answer, and it must
 * drop results below the reranker floor.
 */

import { afterEach, describe, expect, it, vi } from "vitest"
import { MemoryClient } from "../src/plugins/memory/client.js"

const settings = {
	url: "http://bank.test",
	bank: "gmw",
	timeoutMs: 5000,
	minRerank: 0.05,
}

/** Replace global fetch with a stub that answers one JSON body. */
function stubFetch(body: unknown, status = 200) {
	const calls: Array<{ url: string; init?: RequestInit }> = []
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push({ url, init })
			return {
				ok: status >= 200 && status < 300,
				status,
				json: async () => body,
				text: async () => JSON.stringify(body),
			} as unknown as Response
		}),
	)
	return calls
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe("MemoryClient.recall", () => {
	it("reports used:true for an answer with no results", async () => {
		// The distinction this pins: the bank ANSWERED and nothing matched. A
		// caller that treated this as failure would un-ship its fallback.
		stubFetch({ results: [] })
		const outcome = await new MemoryClient(settings).recall({
			query: "apa saja",
		})
		expect(outcome).toEqual({ entries: [], used: true })
	})

	it("reports used:false when the bank is unreachable", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("fetch failed")
			}),
		)
		const outcome = await new MemoryClient(settings).recall({
			query: "apa saja",
		})
		expect(outcome.used).toBe(false)
	})

	it("reports used:false on a non-2xx", async () => {
		stubFetch({ detail: "boom" }, 500)
		const outcome = await new MemoryClient(settings).recall({
			query: "apa saja",
		})
		expect(outcome.used).toBe(false)
	})

	it("drops results below the reranker floor", async () => {
		stubFetch({
			results: [
				{ id: "a", text: "relevan", scores: { reranker: 0.62 } },
				{ id: "b", text: "junk", scores: { reranker: 0.004 } },
			],
		})
		const outcome = await new MemoryClient(settings).recall({ query: "q" })
		expect(outcome.entries.map((e) => e.id)).toEqual(["a"])
	})

	it("keeps an unscored result — absent is not low", async () => {
		// With `enable_reranking` on, a result can still come back without a
		// reranker score. Treating null as 0 would silently drop it.
		stubFetch({ results: [{ id: "a", text: "tanpa skor", scores: null }] })
		const outcome = await new MemoryClient(settings).recall({ query: "q" })
		expect(outcome.entries.map((e) => e.id)).toEqual(["a"])
	})

	it("filters with all_strict, never `any`", async () => {
		// `any` pulls in untagged documents, which is every other writer's row.
		const calls = stubFetch({ results: [] })
		await new MemoryClient(settings).recall({
			query: "q",
			tags: ["app:gmw", "status:clean"],
		})
		const body = JSON.parse(String(calls[0]?.init?.body))
		expect(body.tags).toEqual(["app:gmw", "status:clean"])
		expect(body.tags_match).toBe("all_strict")
	})

	it("omits tag filters entirely when none are given", async () => {
		const calls = stubFetch({ results: [] })
		await new MemoryClient(settings).recall({ query: "q" })
		const body = JSON.parse(String(calls[0]?.init?.body))
		expect(body.tags).toBeUndefined()
		expect(body.tags_match).toBeUndefined()
	})
})

describe("MemoryClient.importDocuments", () => {
	it("does not claim success while the operation is still queued", async () => {
		// The endpoint answers 202 + operation_id. Treating that as durable is
		// how a watermark advances past an import that later fails.
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (String(url).includes("/transfer/import")) {
					return {
						ok: true,
						status: 202,
						json: async () => ({ operation_id: "op1", status: "queued" }),
						text: async () => "",
					} as unknown as Response
				}
				return {
					ok: true,
					status: 200,
					json: async () => ({ operation_id: "op1", status: "processing" }),
					text: async () => "",
				} as unknown as Response
			}),
		)
		const result = await new MemoryClient(settings).importDocuments(
			new Uint8Array([0x50, 0x4b, 3, 4]),
			// A wait short enough that the deadline is reached, so the assertion
			// is about the contract and not about wall-clock timing.
			{ waitMs: 120 },
		)
		expect(result.operationId).toBe("op1")
		expect(result.ok).toBe(false)
		expect(result.status).toBeNull()
	})

	it("claims success only on a completed operation", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (String(url).includes("/transfer/import")) {
					return {
						ok: true,
						status: 202,
						json: async () => ({ operation_id: "op1", status: "queued" }),
						text: async () => "",
					} as unknown as Response
				}
				return {
					ok: true,
					status: 200,
					json: async () => ({ status: "completed" }),
					text: async () => "",
				} as unknown as Response
			}),
		)
		const result = await new MemoryClient(settings).importDocuments(
			new Uint8Array([0x50, 0x4b, 3, 4]),
			{ waitMs: 5000 },
		)
		expect(result).toEqual({
			ok: true,
			operationId: "op1",
			status: "completed",
		})
	})
})
