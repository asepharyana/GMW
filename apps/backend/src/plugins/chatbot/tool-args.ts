/** chatbot tool arguments: reading what the model actually sent, defensively. */

import { createChildLogger } from "../../core/logger/index.js"

const chatbot_toolsLogger = createChildLogger("chatbot.tools")

/** Saturating counter of chatbot tool execution errors (for observability). */
export let toolErrors = 0

const TOOL_ERROR_CAP = 1000

export function toolExecError(err: unknown, name: string): string {
	if (toolErrors < TOOL_ERROR_CAP) toolErrors++
	const detail = (err as Error)?.message ?? "unknown"
	chatbot_toolsLogger.warn(
		{ tool: name, error: detail },
		"Chatbot tool execution failed",
	)
	return `Tool ${name} gagal: ${detail}`
}

/**
 * Read an id argument, whatever shape the model used.
 *
 * `userId` used to be read with `typeof args.userId === "string"` only, so a
 * model that wrote the snowflake as a NUMBER produced `undefined` — and
 * `userMessages(undefined, …)` then queried the whole guild instead of one
 * user, answering a question nobody asked. A number, a numeric string and a
 * quoted id all address the same member, so all three are accepted.
 */
export function readIdArg(value: unknown): string | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim().replace(/^["'`]+|["'`]+$/g, "")
		return trimmed.length > 0 ? trimmed : undefined
	}
	if (typeof value === "number" && Number.isFinite(value)) return String(value)
	return undefined
}

/**
 * Read a free-text query argument.
 *
 * The plural spelling is accepted because models ask for several terms at once:
 * `{"queries":["judi","togel"]}` reached the old code as an absent `query`, the
 * tool searched for the EMPTY string, and the model then reported the resulting
 * flood of rows as if it had searched for something.
 */
export function readQueryArg(args: Record<string, unknown>): string {
	return readSearchTermsArg(args).join(" ")
}

/**
 * Read search phrases without collapsing a model's `queries` array into one
 * exact phrase. A singular `query` remains intact; comma/semicolon separated
 * entries and plural fields are alternatives, so any matching phrase can find
 * a message.
 */
export function readSearchTermsArg(args: Record<string, unknown>): string[] {
	const single = args.query ?? args.q ?? args.keyword ?? args.search
	if (typeof single === "string" && single.trim().length > 0) {
		return splitSearchTerms(single)
	}
	const many = args.queries ?? args.keywords ?? args.terms
	if (Array.isArray(many)) {
		return uniqueSearchTerms(
			many.flatMap((value) =>
				typeof value === "string" ? splitSearchTerms(value) : [],
			),
		)
	}
	if (typeof many === "string" && many.trim().length > 0) {
		const trimmed = many.trim()
		try {
			const parsed: unknown = JSON.parse(trimmed)
			if (Array.isArray(parsed)) {
				return uniqueSearchTerms(
					parsed.flatMap((value) =>
						typeof value === "string" ? splitSearchTerms(value) : [],
					),
				)
			}
		} catch {
			// A comma-separated string is also a common provider representation.
		}
		return splitSearchTerms(trimmed)
	}
	return []
}

function splitSearchTerms(value: string): string[] {
	return uniqueSearchTerms(
		value
			.split(/[,;]+/)
			.map((term) => term.trim().replace(/^["'`]+|["'`]+$/g, ""))
			.filter((term) => term.length > 0),
	)
}

export function uniqueSearchTerms(terms: string[]): string[] {
	const seen = new Set<string>()
	return terms.filter((term) => {
		const key = term.toLocaleLowerCase()
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

/** Escape LIKE metacharacters so a user searching for `%` or `_` gets literal matches. */
export function searchPatterns(terms: string[]): string[] {
	return uniqueSearchTerms(
		terms.map((term) => term.trim()).filter(Boolean),
	).map((term) => `%${term.replace(/[\\%_]/g, "\\$&")}%`)
}

/**
 * Read a small non-negative count argument, clamped to a sane range.
 *
 * Models regularly send `"10"` as a string or a float. Reading it with
 * `typeof value === "number"` alone silently fell back to the default, so a
 * request for 20 rows returned 5 and the model reported a truncated answer as
 * if it were complete.
 */
export function readCountArg(
	value: unknown,
	fallback: number,
	max: number,
	min = 1,
): number {
	const parsed =
		typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10)
	if (!Number.isFinite(parsed)) return fallback
	return Math.min(Math.max(min, Math.round(parsed)), max)
}

/**
 * Plausible account handles that appear inside the messages mentioning a name.
 *
 * The case this exists for: searching "udin" finds no account, but the chat
 * contains `github.com/akhmadkhoirudin`. That handle contains the query and is
 * very likely the account the nickname refers to — yet nothing pointed the
 * model at it, so it answered "no such account" and stopped.
 *
 * Three sources, all cheap and local:
 *  - `@handle` and `<@id>` mention syntax
 *  - the path segment of a link (`github.com/<handle>`)
 *  - any bare token containing the query as a substring
 *
 * Tokens that are only the query itself are dropped: the model already searched
 * those, and re-offering them wastes a step.
 */
export function candidateHandles(mentions: unknown[], query: string): string[] {
	const needle = query.toLocaleLowerCase().replace(/\s+/g, "")
	if (needle.length < 2) return []
	const found = new Set<string>()
	const add = (raw: string) => {
		const handle = raw.trim().replace(/^[@<>!]+|[>]+$/g, "")
		if (handle.length < 3 || handle.length > 40) return
		if (!/^[a-z0-9._-]+$/i.test(handle)) return
		const lower = handle.toLocaleLowerCase()
		// Only handles that actually relate to the query.
		if (!lower.includes(needle) && !needle.includes(lower)) return
		if (lower === needle) return
		found.add(handle)
	}
	for (const row of mentions) {
		if (row === null || typeof row !== "object") continue
		const content = (row as { content?: unknown }).content
		if (typeof content !== "string") continue
		for (const match of content.matchAll(/@([a-z0-9._]{3,40})/gi)) {
			if (match[1]) add(match[1])
		}
		for (const match of content.matchAll(
			/https?:\/\/[^\s/]+\/([a-z0-9._-]{3,40})/gi,
		)) {
			if (match[1]) add(match[1])
		}
		for (const token of content.split(/[^a-z0-9._-]+/i)) {
			add(token)
		}
	}
	return [...found].slice(0, 5)
}

/** Return a username query for direct "who is this person?" questions. */
export function extractUserLookupQuery(message: string): string | null {
	const match = message.match(
		/^\s*(?:siapa(?:kah)?|who\s+is|who's)\s+(.+?)\s*[?!.,]*\s*$/iu,
	)
	if (!match?.[1]) return null
	const query = match[1]
		.replace(/^(?:(?:nama|user|pengguna|member|si)\s+)+/iu, "")
		.trim()
	const firstWord = query.split(/\s+/)[0]?.toLocaleLowerCase()
	// These are usually role/activity questions, not a member-name lookup.
	if (
		["yang", "admin", "moderator", "paling", "bertanggung"].includes(
			firstWord ?? "",
		)
	) {
		return null
	}
	return query.length > 0 ? query : null
}

export function parseUserSearchRows(
	result: string,
): Array<{ user_id: string; username: string }> | null {
	const parsed = parseJsonArray(result)
	if (!parsed) return null
	return parsed.filter(
		(row): row is { user_id: string; username: string } =>
			row !== null &&
			typeof row === "object" &&
			"user_id" in row &&
			"username" in row &&
			typeof row.user_id === "string" &&
			typeof row.username === "string",
	)
}

export function parseJsonArray(result: string): unknown[] | null {
	try {
		const parsed: unknown = JSON.parse(result)
		return Array.isArray(parsed) ? parsed : null
	} catch {
		return null
	}
}

/** Executes a tool call against the real DB and returns a readable result. */
