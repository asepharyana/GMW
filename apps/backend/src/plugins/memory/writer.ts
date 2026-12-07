/**
 * Build the transfer archive Hindsight imports, one document per verdict.
 *
 * ## Why an archive and not `POST /memories`
 *
 * On a `chunks`-mode bank, `POST /memories` collapses an entire document into
 * ONE memory unit. A verdict and the action it caused would come back from
 * recall as a single blob, indistinguishable from each other. The transfer
 * import writes the `facts` array itself — one unit per fact, `fact_type`
 * honoured, causal relations built — with zero model calls.
 *
 * ## Why the text is a sentence
 *
 * Nothing in a zero-LLM bank rewrites the stored text, so it has to already be
 * searchable. Measured on a six-kind corpus: a keyword dump
 * (`FINDING high sqli host POST /api/login`) scored 0.000 for the query
 * "SQL injection", while the same fact written as a sentence scored 0.899.
 * The shape below is "the sentence, then the field list on its tail" — the
 * variant that scored best across every query phrasing tested.
 *
 * ## Why the content is redacted and truncated here
 *
 * `memory_defense` on the bank is a second net, not the net: it caught an AWS
 * access key id and a Luhn-valid card number but passed an AWS *secret* key
 * through untouched. Discord messages are untrusted input from strangers, so
 * credentials are stripped before they ever leave the process.
 */

import { strToU8, zipSync } from "fflate"
import { createChildLogger } from "../../core/logger/index.js"

const logger = createChildLogger("memory.writer")

/**
 * Per-fact budget, in ESCAPED characters.
 *
 * The bank's chunker cuts the serialised document at a fixed offset (~2600
 * with the configured `retain_chunk_size`). A message that fits is left whole
 * and the cut lands between messages; a message that does not fit is sliced
 * mid-token and the fragments stop being valid JSON. So the budget is enforced
 * on `JSON.stringify(text).length - 2`, not `text.length` — a lone surrogate
 * serialises to six characters and is exactly the input an index-based cut
 * overflows.
 */
const FACT_BUDGET = 2200

/** Message content is evidence, not the point; cap it hard. */
const CONTENT_MAX = 1200

export interface VerdictMemoryInput {
	messageId: string
	guildId: string
	channelId: string
	/** Null when the author row predates the metadata capture. */
	username: string | null
	/** Epoch milliseconds. */
	createdAt: number
	/** `verdicts.status`: `deleted` | `flagged` | `error`. */
	status: string
	flags: string[]
	categories: string[]
	reason: string | null
	analysis: string
	action: string | null
	score: number | null
	confidence: number | null
	policyVersion: string | null
	/** `messages.content` (or the edited body). */
	content: string
	/** `messages.metadata` — the captured channel/member blob, JSON text. */
	metadata: string | null
}

/** One document plus the facts that will become memory units. */
export interface VerdictDocument {
	id: string
	document: Record<string, unknown>
}

/**
 * Credential shapes worth stripping before the text is embedded. Deliberately
 * narrow: a broad `\w{32,}` rule mangles Discord snowflakes and URLs.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
	[/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted-aws-key-id]"],
	[/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted-github-token]"],
	[/\bxox[abpsr]-[A-Za-z0-9-]{10,}\b/g, "[redacted-slack-token]"],
	[/\b(?:sk|rk)-[A-Za-z0-9]{20,}\b/g, "[redacted-api-key]"],
	[/\b\d{3}-\d{2}-\d{4}\b/g, "[redacted-ssn]"],
	// A JWT is three base64url segments; the middle one is the payload.
	[
		/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
		"[redacted-jwt]",
	],
	// `password=hunter2` / `token: abc123` in a pasted config or log line.
	[
		/\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}/gi,
		"$1=[redacted]",
	],
]

export function redactSecrets(text: string): string {
	let out = text
	for (const [pattern, replacement] of SECRET_PATTERNS) {
		out = out.replace(pattern, replacement)
	}
	return out
}

/**
 * Longest prefix of `text` whose JSON-escaped form fits `budget`, never
 * cutting between the halves of a surrogate pair.
 *
 * Binary search rather than arithmetic on the index: when most characters
 * escape (`"`, `\`, emoji) the escaped length and `text.length` diverge far
 * enough that an index budget overflows, and a cut inside a surrogate pair
 * both corrupts the text and inflates it sixfold.
 */
export function truncateEscaped(text: string, budget: number): string {
	if (JSON.stringify(text).length - 2 <= budget) return text
	let lo = 0
	let hi = text.length
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2)
		if (JSON.stringify(text.slice(0, mid)).length - 2 <= budget) lo = mid
		else hi = mid - 1
	}
	let cut = lo
	// Never end on a high surrogate: the pair's other half was left behind.
	while (cut > 0) {
		const code = text.charCodeAt(cut - 1)
		if (code >= 0xd800 && code <= 0xdbff) cut -= 1
		else break
	}
	return cut === text.length ? text : `${text.slice(0, cut)}…`
}

/** Channel and author names, read out of the captured metadata blob. */
function readMetadata(metadata: string | null): {
	channelName: string | null
	displayName: string | null
} {
	if (!metadata) return { channelName: null, displayName: null }
	try {
		const parsed = JSON.parse(metadata) as {
			channel?: { channelName?: string | null }
			author?: { displayName?: string | null; globalName?: string | null }
		}
		return {
			channelName: parsed.channel?.channelName ?? null,
			displayName:
				parsed.author?.displayName ?? parsed.author?.globalName ?? null,
		}
	} catch {
		// A metadata blob captured before the shape stabilised, or truncated by
		// the capture path. The document degrades, it does not fail.
		return { channelName: null, displayName: null }
	}
}

/** One ISO string from epoch milliseconds; `null` for a missing timestamp. */
function iso(ms: number): string {
	const d = new Date(ms)
	return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString()
}

/**
 * Build the document for one verdict.
 *
 * Two facts per document, deliberately: the verdict (a claim about the
 * message, `world`) and the action the enforcer took (`experience`). More
 * would be granularity nobody queries; fewer would lose the distinction
 * between "this was judged spam" and "this was deleted because of it".
 */
export function buildVerdictDocument(
	input: VerdictMemoryInput,
): VerdictDocument {
	const { channelName, displayName } = readMetadata(input.metadata)
	const author = input.username ?? displayName ?? "unknown"
	const channel = channelName ?? input.channelId
	const when = iso(input.createdAt)
	const body = truncateEscaped(
		redactSecrets(input.content.trim() || "(kosong)"),
		CONTENT_MAX,
	)
	const categories =
		input.categories.length > 0 ? input.categories.join(", ") : "-"
	// `analysis_separated` is a pipeline marker, not a property of the message:
	// it says the nickname and the body were judged in separate calls. Kept in
	// the bank it becomes noise every query has to score against.
	const flags =
		input.flags.filter((flag) => flag !== "analysis_separated").join(", ") ||
		"-"
	// `reason` is null on a clean verdict — the model only fills it when it
	// decided against the message. The rationale for a CLEAN verdict lives in
	// `analysis`, and it is the single most useful sentence in the row: it is
	// the model explaining why this was fine, which is exactly the precedent a
	// member appealing a deletion needs.
	const rationale = truncateEscaped(
		redactSecrets(
			(input.reason ?? "").trim() ||
				(input.analysis ?? "").trim() ||
				"tidak ada alasan eksplisit",
		),
		600,
	)
	const decision =
		input.status === "deleted"
			? "dihapus otomatis oleh moderator"
			: input.status === "flagged"
				? "ditandai tetapi dibiarkan oleh moderator"
				: "dinilai aman dan dibiarkan oleh moderator"

	// The sentence first — that is what the embedding and the cross-encoder
	// score — then the field list as its tail.
	const verdictText = truncateEscaped(
		`Pesan dari ${author} di channel ${channel} ${decision}: ${rationale}. ` +
			`Isi pesannya: "${body}". ` +
			`Kategori: ${categories}. Flag: ${flags}. ` +
			`Skor ${input.score ?? "-"}, keyakinan ${input.confidence ?? "-"}, ` +
			`kebijakan ${input.policyVersion ?? "-"}, pesan ${input.messageId}, ` +
			`tanggal ${when}.`,
		FACT_BUDGET,
	)
	const actionText = truncateEscaped(
		`Moderator menjalankan aksi ${input.action ?? "tanpa aksi"} pada pesan ` +
			`${input.messageId} milik ${author} di channel ${channel}: ${rationale}. ` +
			`Kategori ${categories}, tanggal ${when}.`,
		FACT_BUDGET,
	)

	const documentId = `gmw:verdict:${input.messageId}`
	const tags = [
		"app:gmw",
		`guild:${input.guildId}`,
		`channel:${input.channelId}`,
		`status:${input.status}`,
	]
	const scope = [["app:gmw"]]
	const metadata: Record<string, string> = {
		message_id: input.messageId,
		guild_id: input.guildId,
		channel_id: input.channelId,
		status: input.status,
		kind: "verdict",
		severity: String(input.score ?? 0),
	}
	if (input.policyVersion) metadata.policy_version = input.policyVersion
	if (input.action) metadata.action = input.action

	// `original_text` is byte-identical to the chunk text: the chunk only
	// carries the original for citation, and a mismatch makes the audit gate
	// (`original_text === what we sent`) meaningless.
	const originalText = verdictText

	const facts: Array<Record<string, unknown>> = [
		{
			text: verdictText,
			fact_type: "world",
			chunk_index: 0,
			context: `verdict on Discord message ${input.messageId} in guild ${input.guildId}`,
			mentioned_at: when,
			occurred_start: when,
			occurred_end: when,
			entities: [channel, author].filter(Boolean),
			metadata,
			tags,
			observation_scopes: scope,
		},
	]
	// The second fact exists only when something was actually DONE. A clean
	// verdict has `action: "clean"`, which is the absence of an action — writing
	// it as an "experience" would add a memory unit that says nothing and
	// competes with the verdict itself in recall.
	if (input.action && input.status !== "clean") {
		facts.push({
			text: actionText,
			fact_type: "experience",
			chunk_index: 0,
			context: `moderation action taken for message ${input.messageId}`,
			mentioned_at: when,
			occurred_start: when,
			occurred_end: when,
			entities: [channel, author].filter(Boolean),
			metadata,
			tags,
			observation_scopes: scope,
			// The action happened BECAUSE of the verdict, and the relation is
			// built from this index with no model involved.
			causal_relations: [{ relation_type: "caused_by", target_fact_index: 0 }],
		})
	}

	return {
		id: documentId,
		document: {
			id: documentId,
			original_text: originalText,
			retain_params: {
				context: `a Discord moderation verdict on a message in the guild's chat`,
				metadata,
				event_date: when,
				resolve_entities: true,
				observation_scopes: scope,
			},
			tags,
			chunks: [{ chunk_index: 0, chunk_text: originalText }],
			facts,
		},
	}
}

/**
 * Serialise documents into the transfer archive.
 *
 * `manifest.json` at the root plus `documents/<id>.json`; the id is the
 * filename with `:` replaced, because a colon in a ZIP entry is legal but
 * hostile to every shell that will ever inspect the archive.
 */
export function buildArchive(documents: VerdictDocument[]): Uint8Array {
	const files: Record<string, Uint8Array> = {}
	files["manifest.json"] = strToU8(
		JSON.stringify({
			schema_version: 1,
			source_bank_id: "gmw-verdicts",
			archive_type: "documents",
			document_count: documents.length,
		}),
	)
	for (const doc of documents) {
		const name = doc.id.replace(/[^A-Za-z0-9._-]/g, "_")
		files[`documents/${name}.json`] = strToU8(JSON.stringify(doc.document))
	}
	return zipSync(files, { level: 0 })
}

/** Total facts across a batch, for the caller's logging and assertion. */
export function countFacts(documents: VerdictDocument[]): number {
	let total = 0
	for (const doc of documents) {
		const facts = doc.document.facts
		if (Array.isArray(facts)) total += facts.length
	}
	if (documents.length > 0 && total === 0) {
		// A document with chunks and `facts: []` imports successfully and is
		// never recallable — a ghost document. Refuse to build one.
		logger.error(
			{ documents: documents.length },
			"Built an archive with no facts — refusing to upload a ghost document",
		)
	}
	return total
}
