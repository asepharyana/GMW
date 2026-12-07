/**
 * Recall for the dashboard and the chatbot — read-only, fail-open.
 *
 * Every function here returns `used: false` when the bank cannot answer, so a
 * caller can fall back to its existing query. `used: true` with zero entries is
 * the bank's own answer ("nothing matched") and must NOT trigger a fallback.
 *
 * The reranker floor is applied inside `MemoryClient.recall`, because on a
 * zero-LLM bank the cross-encoder score is the only one that means "this
 * answers the question" — the semantic score is high for anything in the same
 * vocabulary, which is exactly how a keyword dump gets returned for a question
 * it does not answer.
 */

import { createChildLogger } from "../../core/logger/index.js"
import type { MemoryClient, RecalledFact, RecallOutcome } from "./client.js"

const logger = createChildLogger("memory.recall")

export type VerdictStatus = "deleted" | "flagged" | "clean"

export interface SimilarVerdict {
	messageId: string | null
	text: string
	channelId: string | null
	status: string | null
	/** Cross-encoder relevance, 0-1. */
	score: number
}

/** A recalled fact's `message_id`, or null when the metadata lacks one. */
function messageIdOf(fact: RecalledFact): string | null {
	return fact.metadata?.message_id ?? null
}

/** Flatten a recall into what a UI renders. */
export function toSimilarVerdicts(outcome: RecallOutcome): SimilarVerdict[] {
	return outcome.entries.map((fact) => ({
		messageId: messageIdOf(fact),
		text: fact.text,
		channelId: fact.metadata?.channel_id ?? null,
		status: fact.metadata?.status ?? null,
		score: fact.reranker ?? 0,
	}))
}

export class MemoryRecall {
	constructor(
		private readonly client: MemoryClient,
		private readonly enabled: boolean,
	) {}

	/** True when recall is wired on; callers can skip work entirely when false. */
	get isEnabled(): boolean {
		return this.enabled
	}

	/**
	 * Verdicts semantically similar to a message.
	 *
	 * `excludeMessageId` is required in practice: the caller is usually looking
	 * at a message that IS in the bank, and returning it as its own precedent
	 * is worse than returning nothing.
	 *
	 * `statuses` is the whole point of indexing clean verdicts too. Asking "why
	 * was this deleted" wants `deleted`; asking "is this kind of message
	 * allowed here" wants `clean`, and that is the question a member appealing
	 * a deletion is really asking. Default is both, because a general question
	 * needs the contrast to be meaningful.
	 */
	async similarToMessage(input: {
		messageId: string
		query: string
		limit?: number
		/** Restrict to one guild, so a precedent is not from another server. */
		guildId?: string
		statuses?: VerdictStatus[]
	}): Promise<RecallOutcome> {
		if (!this.enabled) return { entries: [], used: false }
		const query = input.query.trim()
		if (query.length < 8) {
			// A three-word body ("wts akun discord") embeds into the same region
			// as hundreds of other short messages, so the reranker cannot
			// separate them. Better to answer nothing than to answer wrongly.
			return { entries: [], used: false }
		}
		const tags = ["app:gmw"]
		if (input.guildId) tags.push(`guild:${input.guildId}`)
		// `all_strict` tag matching means several `status:` tags would AND to
		// nothing, so the filter is a single status at a time. The caller picks.
		const statuses = input.statuses ?? ["deleted"]
		const wanted = statuses[0] ?? "deleted"
		tags.push(`status:${wanted}`)
		const outcome = await this.client.recall({
			query,
			// Ask for one extra so excluding the caller's own document cannot
			// leave the list short.
			limit: (input.limit ?? 5) + 1,
			tags,
		})
		if (!outcome.used) return outcome
		const filtered = outcome.entries.filter(
			(fact) => messageIdOf(fact) !== input.messageId,
		)
		logger.debug(
			{ found: outcome.entries.length, kept: filtered.length, wanted },
			"Similar-verdict recall",
		)
		return {
			entries: filtered.slice(0, input.limit ?? 5),
			used: true,
		}
	}

	/**
	 * Free-text search, used by the chatbot's `search_similar_verdicts` tool.
	 *
	 * No status filter by default: "was this allowed?" is answered by seeing
	 * both outcomes side by side, and the tool's results carry each status so
	 * the model can tell them apart.
	 */
	async search(input: {
		query: string
		limit?: number
		guildId?: string
		channelId?: string
		statuses?: VerdictStatus[]
	}): Promise<RecallOutcome> {
		if (!this.enabled) return { entries: [], used: false }
		const tags = ["app:gmw"]
		if (input.guildId) tags.push(`guild:${input.guildId}`)
		if (input.channelId) tags.push(`channel:${input.channelId}`)
		if (input.statuses && input.statuses.length === 1) {
			tags.push(`status:${input.statuses[0]}`)
		}
		return this.client.recall({
			query: input.query,
			limit: input.limit ?? 5,
			tags,
		})
	}
}
