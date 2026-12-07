/**
 * Hindsight HTTP client — the only place in GMW that speaks to the bank.
 *
 * Deliberately a thin `fetch` wrapper rather than an SDK: the surface GMW uses
 * is five endpoints, and a generated client would drag in a schema that drifts
 * with the server. The shapes below were read from the live OpenAPI document,
 * not from docs.
 *
 * ## Fail-open is a return value, not an exception
 *
 * Every caller of this module sits on a path that must keep working when the
 * bank does not: message capture, moderation, and the dashboard. So a failure
 * is not thrown — `recall` reports `used: false` and the caller falls back to
 * whatever it did before. That distinction is load-bearing and easy to lose:
 * a reader that returns only `entries` cannot tell "the bank answered, nothing
 * matched" from "the bank could not answer", so an empty bank silently
 * un-ships the fallback path it was meant to augment.
 *
 * ## What must never be called
 *
 * `POST /memories` (collapses a document into ONE memory unit),
 * `POST /consolidate`, and anything with `reflect` — all of them either lose
 * per-fact granularity or call a chat model. This bank is zero-LLM; see
 * `writer.ts` for the import path that preserves facts.
 */

import { createChildLogger } from "../../core/logger/index.js"

const logger = createChildLogger("memory.client")

/** One recalled fact, flattened to what GMW renders. */
export interface RecalledFact {
	/** Memory unit id (not the document id). */
	id: string
	text: string
	documentId: string | null
	metadata: Record<string, string> | null
	tags: string[]
	/** Cross-encoder relevance, 0-1. Null when the reranker did not score it. */
	reranker: number | null
}

/**
 * A recall outcome. `used` is the honest answer to "did the bank answer?" —
 * `used: true` with zero entries means it answered and nothing matched;
 * `used: false` means it could not answer and the caller must fall back.
 */
export interface RecallOutcome {
	entries: RecalledFact[]
	used: boolean
}

export interface MemoryClientSettings {
	url: string
	bank: string
	timeoutMs: number
	/** Reranker floor; results below it are dropped before they reach a caller. */
	minRerank: number
}

interface RecallResponse {
	results?: Array<{
		id: string
		text: string
		document_id?: string | null
		metadata?: Record<string, string> | null
		tags?: string[] | null
		scores?: { reranker?: number | null } | null
	}>
}

/** Serialise a query string array for the server's tag filters. */
function tagFilters(tags: string[] | undefined): Record<string, unknown> {
	if (!tags || tags.length === 0) return {}
	// `all_strict` is the ONLY correct mode for isolation: `any` pulls in
	// untagged rows, which is every other writer's document.
	return { tags, tags_match: "all_strict" }
}

export class MemoryClient {
	private readonly base: string
	constructor(private readonly settings: MemoryClientSettings) {
		this.base = `${settings.url.replace(/\/+$/, "")}/v1/default/banks/${encodeURIComponent(settings.bank)}`
	}

	/** One request with a hard deadline. Returns null on any failure. */
	private async request<T>(
		path: string,
		init: RequestInit & { timeoutMs?: number } = {},
	): Promise<T | null> {
		const { timeoutMs, ...rest } = init
		const deadline = timeoutMs ?? this.settings.timeoutMs
		const controller = new AbortController()
		const timer = setTimeout(() => controller.abort(), deadline)
		try {
			const res = await fetch(`${this.base}${path}`, {
				...rest,
				signal: controller.signal,
			})
			if (!res.ok) {
				// The body carries the reason (a 422 names the offending field);
				// the status alone is not diagnosable.
				const body = await res.text().catch(() => "")
				logger.warn(
					{ path, status: res.status, body: body.slice(0, 400) },
					"Hindsight request failed",
				)
				return null
			}
			return (await res.json()) as T
		} catch (err) {
			// AbortError lands here too: a timeout is a failure, not an empty
			// result. Log under `err` so pino serialises the message and stack.
			logger.warn(
				{ err, path, deadline },
				"Hindsight request errored or timed out",
			)
			return null
		} finally {
			clearTimeout(timer)
		}
	}

	/**
	 * Semantic search over the bank.
	 *
	 * Returns `used: false` for every failure mode so the caller can fall back
	 * to its own query. Never throws.
	 */
	async recall(input: {
		query: string
		limit?: number
		tags?: string[]
		/** Override the client's floor for one call. */
		minRerank?: number
	}): Promise<RecallOutcome> {
		const limit = Math.min(Math.max(1, input.limit ?? 5), 20)
		const minRerank = input.minRerank ?? this.settings.minRerank
		const body = {
			query: input.query,
			budget: "low" as const,
			max_tokens: 2048,
			...tagFilters(input.tags),
		}
		const res = await this.request<RecallResponse>("/memories/recall", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		})
		if (!res) return { entries: [], used: false }
		const entries: RecalledFact[] = []
		for (const r of res.results ?? []) {
			const reranker = r.scores?.reranker ?? null
			// Threshold HERE rather than server-side: `min_scores` also filters
			// the keyword and semantic channels, and on a zero-LLM bank the
			// reranker is the only score that means "this answers the question".
			if (reranker !== null && reranker < minRerank) continue
			entries.push({
				id: r.id,
				text: r.text,
				documentId: r.document_id ?? null,
				metadata: r.metadata ?? null,
				tags: r.tags ?? [],
				reranker,
			})
			if (entries.length >= limit) break
		}
		return { entries, used: true }
	}

	/**
	 * Upload a transfer archive (`manifest.json` + `documents/*.json`).
	 *
	 * This is the ONLY write path. It preserves one memory unit per fact,
	 * which `POST /memories` does not.
	 *
	 * ## Why this waits
	 *
	 * The endpoint answers `202 {operation_id, status: "queued"}` — it does NOT
	 * mean the documents exist yet. A caller that treats the 202 as success and
	 * advances its watermark loses those verdicts permanently: the import can
	 * still fail after the fact, and nothing re-sends them. So the default is to
	 * wait for a terminal status, and `ok: false` means "did not land", not
	 * "request rejected".
	 */
	async importDocuments(
		archive: Uint8Array,
		options: {
			documentConflict?: "skip" | "replace" | "new-id"
			/** Imports re-embed every fact, so this is not a short deadline. */
			timeoutMs?: number
			/**
			 * How long to wait for the import to reach a terminal status. `0`
			 * returns as soon as the request is accepted (queued), which is only
			 * correct for a fire-and-forget caller that does not advance a
			 * watermark.
			 */
			waitMs?: number
		} = {},
	): Promise<{
		ok: boolean
		operationId: string | null
		status: string | null
	}> {
		const form = new FormData()
		// `zipSync` returns `Uint8Array<ArrayBufferLike>`, which TS refuses as a
		// BlobPart; a plain ArrayBuffer copy is both typed correctly and cheap
		// next to the network call.
		const buffer = new ArrayBuffer(archive.byteLength)
		new Uint8Array(buffer).set(archive)
		form.set(
			"file",
			new Blob([buffer], { type: "application/zip" }),
			"transfer.zip",
		)
		const query = new URLSearchParams({
			mode: "merge",
			document_conflict: options.documentConflict ?? "replace",
		})
		const res = await this.request<{
			operation_id?: string
			status?: string
		}>(`/transfer/import?${query.toString()}`, {
			method: "POST",
			body: form,
			timeoutMs: options.timeoutMs ?? 120_000,
		})
		if (!res) return { ok: false, operationId: null, status: null }
		const operationId = res.operation_id ?? null
		const waitMs = options.waitMs ?? 180_000
		if (!operationId || waitMs <= 0) {
			// Accepted but unverified. The caller MUST NOT treat this as durable.
			return { ok: true, operationId, status: res.status ?? null }
		}
		const status = await this.awaitOperation(operationId, waitMs)
		return { ok: status === "completed", operationId, status }
	}

	/**
	 * Poll one operation until it reaches a terminal status.
	 *
	 * Bounded by `waitMs` in total, not per attempt: the import of 100 documents
	 * takes tens of seconds and re-tries nothing, so a per-attempt deadline
	 * would report success on an operation that is still running.
	 */
	async awaitOperation(
		operationId: string,
		waitMs: number,
	): Promise<string | null> {
		const deadline = Date.now() + waitMs
		let delay = 500
		while (Date.now() < deadline) {
			const res = await this.request<{ status?: string }>(
				`/operations/${encodeURIComponent(operationId)}`,
			)
			const status = res?.status ?? null
			if (
				status === "completed" ||
				status === "failed" ||
				status === "cancelled"
			) {
				if (status !== "completed") {
					logger.error(
						{ operationId, status },
						"Hindsight import did not complete",
					)
				}
				return status
			}
			// No `await sleep` helper exists in this codebase's style, and a
			// tight loop would hammer the bank; back off to a 3s ceiling.
			await new Promise((resolve) => setTimeout(resolve, delay))
			delay = Math.min(delay * 2, 3000)
		}
		logger.warn(
			{ operationId, waitMs },
			"Hindsight import still running at the deadline — its watermark must NOT advance",
		)
		return null
	}

	/** Document count and health counters. `null` when the bank is unreachable. */
	async stats(): Promise<{
		documents: number
		observations: number
		lastConsolidatedAt: string | null
	} | null> {
		const res = await this.request<{
			total_documents?: number
			total_observations?: number
			last_consolidated_at?: string | null
		}>("/stats")
		if (!res) return null
		return {
			documents: res.total_documents ?? 0,
			observations: res.total_observations ?? 0,
			lastConsolidatedAt: res.last_consolidated_at ?? null,
		}
	}

	/**
	 * Delete one document. Sequential on purpose: parallel deletes deadlock the
	 * bank's operations against Postgres.
	 */
	async deleteDocument(id: string): Promise<boolean> {
		const res = await this.request<unknown>(
			`/documents/${encodeURIComponent(id)}`,
			{ method: "DELETE" },
		)
		return res !== null
	}

	/** Oldest-first document ids, for pruning. Empty on failure. */
	async listDocuments(limit: number): Promise<string[]> {
		const res = await this.request<{
			items?: Array<{ id?: string; document_id?: string }>
		}>(`/documents?limit=${Math.min(Math.max(1, limit), 500)}`)
		if (!res) return []
		return (res.items ?? [])
			.map((item) => item.id ?? item.document_id)
			.filter((id): id is string => typeof id === "string")
	}
}
