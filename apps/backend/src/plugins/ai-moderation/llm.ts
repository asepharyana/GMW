/** ai-moderation LLM gateway: the model call, its deadline and its image parts. */

import { type LanguageModel, streamText } from "ai"
import { createAiLanguageModel } from "../../core/ai/provider.js"
import { config } from "../../core/config/index.js"

export type LlmRequest = {
	system: string
	user: string
	/** Per-call deadline. Must stay below the worker's lease. */
	timeoutMs: number
	/**
	 * Image parts sent as REAL multimodal content blocks, not as text.
	 *
	 * This exists because a vision model handed the URL as a string answers
	 * "Tidak dapat memproses URL gambar" — it will not fetch the URL itself.
	 * Verified against the production router: the identical prompt with the
	 * image as an `image_url` part describes the image; with the URL inlined in
	 * the text it refuses. So the vision pass MUST go through this field.
	 */
	images?: LlmImagePart[]
}

export type LlmImagePart = {
	/** Remote URL or a `data:` URI. Passed to the model verbatim. */
	url: string
	/** Optional hint; ignored by providers that key off the URL scheme. */
	mimeType?: string
}

export interface LlmGateway {
	/**
	 * Recorded on `verdicts.model` and `analysis_attempts.model` so a verdict can
	 * be traced to the model that produced it.
	 */
	readonly modelLabel?: string
	complete(req: LlmRequest): Promise<string>
}

export class LlmUnavailableError extends Error {
	constructor(
		message: string,
		readonly cause?: unknown,
	) {
		super(message)
		this.name = "LlmUnavailableError"
	}
}

let client: LanguageModel | null = null

let visionClient: LanguageModel | null = null

function getClient(): LanguageModel {
	if (!config.AI_LLM_API_KEY) {
		throw new LlmUnavailableError(
			"AI_LLM_API_KEY is not set — cannot run moderation",
		)
	}
	if (!client) {
		client = createAiLanguageModel({
			apiKey: config.AI_LLM_API_KEY,
			baseUrl: config.AI_LLM_BASE_URL,
			model: config.AI_LLM_MODEL,
			name: "gmw-moderation",
			disableThinking: config.AI_LLM_DISABLE_THINKING,
		})
	}
	return client
}

/**
 * The multimodal client, deliberately a SEPARATE instance from the text one.
 *
 * The vision pass may need a different base URL, key and model alias, and
 * caching one client for both meant the vision call silently inherited the
 * text model. That is how the feature shipped inert: the image was described
 * by a text model that cannot see images.
 */
function getVisionClient(): LanguageModel {
	const apiKey = config.AI_LLM_VISION_API_KEY ?? config.AI_LLM_API_KEY
	if (!apiKey) {
		throw new LlmUnavailableError(
			"AI_LLM_API_KEY is not set — cannot run vision analysis",
		)
	}
	if (!visionClient) {
		visionClient = createAiLanguageModel({
			apiKey,
			baseUrl: config.AI_LLM_VISION_BASE_URL ?? config.AI_LLM_BASE_URL,
			model: config.AI_LLM_VISION_MODEL,
			name: "gmw-vision",
			disableThinking: config.AI_LLM_DISABLE_THINKING,
		})
	}
	return visionClient
}

/** Build the user message: plain text, plus one image part per URL. */
function buildUserContent(
	text: string,
	images: LlmImagePart[] | undefined,
):
	| string
	| Array<{ type: "text"; text: string } | { type: "image"; image: URL }> {
	if (!images || images.length === 0) return text
	return [
		{ type: "text", text },
		...images.map((img) => ({
			type: "image" as const,
			image: new URL(img.url),
		})),
	]
}

/**
 * Covers the response shapes the streaming path can produce. Providers differ
 * in field name, so try each in turn rather than assuming OpenAI's layout.
 */
type StreamChunk = {
	choices?: Array<{
		delta?: {
			content?: string | null
			reasoning_content?: string | null
			reasoning?: string | null
		}
		message?: {
			content?: string | null
		}
		finish_reason?: string | null
	}>
	message?: {
		content?: string | null
	}
	content?: string
}

/**
 * Split one chunk into (answer, reasoning).
 *
 * The single-accumulator version of this merged the two: a reasoning model
 * streams `content: null` while it thinks, so every reasoning token landed in
 * the same string the answer later went into, and the parser received
 * "…thinking about whether m1 is spam…{"results":[…]}" — one brace in the
 * thinking was enough to point the JSON scanner at the wrong object. Keeping
 * the two apart and preferring the answer is what makes the reply readable at
 * all on such a model.
 */
export function splitChunkText(chunk: StreamChunk | null | undefined): {
	content: string
	reasoning: string
} {
	if (!chunk) return { content: "", reasoning: "" }
	const choice = chunk.choices?.[0]
	const content =
		choice?.delta?.content ||
		choice?.message?.content ||
		chunk.message?.content ||
		chunk.content ||
		""
	const reasoning =
		choice?.delta?.reasoning_content || choice?.delta?.reasoning || ""
	return { content, reasoning }
}

export class HttpLlmGateway implements LlmGateway {
	readonly modelLabel: string
	constructor(
		readonly model: string,
		/**
		 * Which credential/endpoint pair this gateway talks to. Vision needs its
		 * own because it can use a different model, key and base URL than the
		 * text moderation pass.
		 */
		readonly lane: "text" | "vision" = "text",
	) {
		this.modelLabel = model
	}
	async complete(req: LlmRequest): Promise<string> {
		const c = this.lane === "vision" ? getVisionClient() : getClient()
		const userContent = buildUserContent(req.user, req.images)
		// A runaway generation must not be allowed to grow the heap without limit.
		//
		// `max_tokens` is a request, not a guarantee: the router in front of the
		// model has already been observed ignoring it and emitting a repetition
		// loop (one stored vision description is 70KB of the same sentence), so
		// `acc += chunk` below has no inherent ceiling. At ~4 bytes per character
		// a 60MB accumulation is enough to abort a 560MB heap, and it happens
		// inside the same process that serves the dashboard and capture.
		//
		// The ceiling is deliberately generous — `max_tokens` (16384) is far
		// smaller than this — so it can only trip on a genuine runaway, never on
		// a legitimately long verdict batch. Tripping it is a normal
		// LlmUnavailableError, so the worker's durable attempt counter retries the
		// message instead of the process dying.
		const MAX_COMPLETION_CHARS = 1000000
		try {
			// Stream first: the router always answers with SSE, and a non-stream
			// request waits for the whole body and can time out on a slow model.
			// The SDK exposes the same split the old hand-rolled parser needed:
			// `text-delta` is the answer, `reasoning-delta` is the model thinking.
			// Keeping them apart matters — a reasoning model emits content:null
			// while it thinks, and merging the two put a thinking brace in front
			// of the JSON so the scanner read the wrong object.
			const result = streamText({
				model: c,
				system: req.system,
				messages: [{ role: "user", content: userContent }],
				temperature: 0.2,
				maxOutputTokens: config.AI_LLM_MAX_COMPLETION_TOKENS,
				maxRetries: 0,
				timeout: req.timeoutMs,
			})
			let answer = ""
			let reasoning = ""
			for await (const part of result.fullStream) {
				if (part.type === "text-delta") {
					answer += part.text
				} else if (part.type === "reasoning-delta") {
					reasoning += part.text
				} else if (part.type === "error") {
					throw part.error
				}
				// Both channels count toward the ceiling: a repetition loop can
				// run in either one, and a runaway in reasoning grows the heap
				// just as fast as one in the answer.
				if (answer.length + reasoning.length > MAX_COMPLETION_CHARS) {
					throw new LlmUnavailableError(
						`completion exceeded ${MAX_COMPLETION_CHARS} chars — treating as a runaway generation`,
					)
				}
			}
			const content = answer.trim().length > 0 ? answer : reasoning
			if (content.trim().length > 0) return content
			throw new LlmUnavailableError("empty completion content")
		} catch (err) {
			if (err instanceof LlmUnavailableError) throw err
			throw new LlmUnavailableError(
				err instanceof Error ? err.message : String(err),
				err,
			)
		}
	}
}

export function createDefaultGateway(): LlmGateway {
	return new HttpLlmGateway(config.AI_LLM_MODEL)
}

/**
 * The multimodal gateway for the vision pass.
 *
 * Separate from the text gateway on purpose: it resolves its own client, its
 * own key and its own model alias. Sharing one instance is what made the
 * vision call fall back to the text model, which cannot see images.
 */
export function createDefaultVisionGateway(): LlmGateway {
	return new HttpLlmGateway(config.AI_LLM_VISION_MODEL, "vision")
}
