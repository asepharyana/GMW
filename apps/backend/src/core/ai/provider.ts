import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { LanguageModel } from "ai"

export interface AiProviderSettings {
	apiKey?: string
	baseUrl: string
	model: string
	name: string
	disableThinking?: boolean
}

/**
 * Build every GMW model through the Vercel AI SDK's OpenAI-compatible adapter.
 * Keeping this in one place prevents chatbot, moderation, and vision from
 * quietly drifting into different HTTP clients or request semantics.
 */
export function createAiLanguageModel(
	settings: AiProviderSettings,
): LanguageModel {
	const provider = createOpenAICompatible({
		baseURL: settings.baseUrl,
		name: settings.name,
		apiKey: settings.apiKey,
		includeUsage: true,
		transformRequestBody: (body) => {
			if (!settings.disableThinking) return body
			return {
				...body,
				reasoning_effort: "none",
				chat_template_kwargs: { enable_thinking: false },
			}
		},
	})
	return provider.chatModel(settings.model)
}
