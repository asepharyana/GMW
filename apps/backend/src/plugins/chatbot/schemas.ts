/** chatbot request schemas: the wire contract for the chat procedure. */

import { z } from "zod"

export const contextSchema = z.object({
	messageCount: z.number().int().nonnegative().optional(),
	activeParticipants: z.number().int().nonnegative().optional(),
	lastActivity: z.string().datetime().optional(),
	topicsDiscussed: z.array(z.string()).optional(),
	guildId: z.string().optional(),
	channelId: z.string().optional(),
})

export const chatRequestSchema = z.object({
	message: z.string().min(1, "Message is required"),
	context: contextSchema.optional(),
})

/** Per-browser conversation actor IDs are opaque capabilities, not account IDs. */
export const chatbotActorIdSchema = z.union([
	z.string().uuid(),
	// Preserve IDs created by older browsers without crypto.randomUUID().
	z.string().regex(/^anon-[a-z0-9]{1,32}$/i),
])
