/** chatbot plugin: procedures and the registry entry. */

import { os } from "@orpc/server"
import { z } from "zod"
import { definePlugin } from "../../core/plugins.js"
import { ChatbotRepository } from "./repository.js"
import { chatbotActorIdSchema, chatRequestSchema } from "./schemas.js"
import { ChatbotService } from "./service.js"

export function createChatbotRouter(chatbotService: ChatbotService) {
	return {
		chat: os
			.input(
				chatRequestSchema.extend({
					// Per-browser actor id. Requiring it prevents accidental sharing
					// through the old global "anonymous" fallback.
					userId: chatbotActorIdSchema,
				}),
			)
			.handler(async ({ input }) => {
				const response = await chatbotService.processMessage(
					input.message,
					input.context,
					input.userId,
				)
				await chatbotService.saveConversation({
					userId: input.userId,
					userMessage: input.message,
					botResponse: response,
					context: input.context,
					timestamp: new Date(),
				})
				return { response, timestamp: new Date().toISOString() }
			}),
		history: os
			.input(
				z.object({
					limit: z.coerce.number().int().positive().max(100).default(50),
					userId: chatbotActorIdSchema,
				}),
			)
			.handler(async ({ input }) => {
				const history = await chatbotService.getChatHistory(
					input.userId,
					input.limit,
				)
				return { history, total: history.length }
			}),
		// The transcript is an anonymous, per-browser feature: its opaque actor
		// id already scopes chat writes and history reads. Do not route this through
		// the privileged shared-state mutation token, which is never shipped to the
		// browser. Requiring the actor id also avoids deleting a shared fallback row.
		clearHistory: os
			.input(z.object({ userId: chatbotActorIdSchema }))
			.handler(async ({ input }) => {
				await chatbotService.clearChatHistory(input.userId)
				return { ok: true }
			}),
	}
}

// Plugin registration

export const chatbotPlugin = definePlugin({
	createService: ({ db, config }) =>
		new ChatbotService(new ChatbotRepository(db), {
			apiKey: config.AI_LLM_API_KEY,
			baseUrl: config.AI_LLM_BASE_URL,
			model: config.AI_LLM_MODEL,
			defaultGuildId: config.EFFECTIVE_MONITOR_GUILD_IDS[0],
		}),
	createRouter: createChatbotRouter,
})
