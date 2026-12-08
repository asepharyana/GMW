/**
 * The model call that turns one member-day digest into one sentence.
 *
 * Deliberately its own tiny gateway rather than reusing the moderation one:
 * the moderation gateway streams a batch verdict with a 16k output ceiling and
 * a per-batch deadline, and none of that applies here. A summary is 1-3
 * sentences, non-streaming, with a small ceiling — and it must be impossible for
 * a runaway summary to consume the budget a verdict batch needs.
 */

import { generateText } from "ai"
import { createAiLanguageModel } from "../../core/ai/provider.js"
import { config } from "../../core/config/index.js"
import { createChildLogger } from "../../core/logger/index.js"
import { buildSummaryPrompt, type UserDayDigest } from "./digest.js"

const logger = createChildLogger("user-summary.writer")

/**
 * A failed summary call.
 *
 * Thrown, never swallowed into a placeholder sentence: the caller must be able
 * to tell "this member had a quiet day" from "we could not describe it". The
 * scheduler leaves the day unwritten on this error, so the next tick retries
 * rather than storing an invented summary that reads like a real one.
 */
export class SummaryUnavailableError extends Error {
	constructor(
		message: string,
		readonly cause?: unknown,
	) {
		super(message)
		this.name = "SummaryUnavailableError"
	}
}

export interface SummaryWriter {
	/** Recorded on the row, so a bad batch can be traced to the model. */
	readonly modelLabel: string
	summarize(digest: UserDayDigest): Promise<string>
}

export class LlmSummaryWriter implements SummaryWriter {
	readonly modelLabel = config.AI_LLM_MODEL

	async summarize(digest: UserDayDigest): Promise<string> {
		if (!config.AI_LLM_API_KEY) {
			throw new SummaryUnavailableError(
				"AI_LLM_API_KEY is not set — cannot summarise member days",
			)
		}
		const prompt = buildSummaryPrompt(digest)
		try {
			const result = await generateText({
				model: createAiLanguageModel({
					apiKey: config.AI_LLM_API_KEY,
					baseUrl: config.AI_LLM_BASE_URL,
					model: config.AI_LLM_MODEL,
					name: "gmw-user-summary",
					disableThinking: config.AI_LLM_DISABLE_THINKING,
				}),
				system: prompt.system,
				prompt: prompt.user,
				temperature: 0.2,
				maxOutputTokens: config.USER_SUMMARY_MAX_TOKENS,
				maxRetries: 0,
				timeout: config.USER_SUMMARY_TIMEOUT_MS,
			})
			const text = result.text.trim()
			if (text.length === 0) {
				throw new SummaryUnavailableError(
					`empty summary for ${digest.userId} on ${digest.day}`,
				)
			}
			logger.debug(
				{ userId: digest.userId, day: digest.day, chars: text.length },
				"Summarised a member day",
			)
			return text
		} catch (err) {
			if (err instanceof SummaryUnavailableError) throw err
			throw new SummaryUnavailableError(
				`summary call failed for ${digest.userId} on ${digest.day}: ${
					err instanceof Error ? err.message : String(err)
				}`,
				err,
			)
		}
	}
}
