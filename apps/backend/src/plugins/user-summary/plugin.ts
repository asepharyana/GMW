/**
 * user-summary: the daily member summary as a feature — read paths plus the
 * writer hook.
 *
 * Replaces the `memory` plugin (a Hindsight bank). The public question is the
 * same one the precedent panel asked — "what is this member's standing here?" —
 * but the answer is a sentence per day written once, instead of a semantic
 * search over a document store that grew with every verdict.
 *
 * ## Why the reads are per member, not per message
 *
 * The bank was queried with a message body to find "similar" precedents, which
 * made every panel open a search. A day summary is keyed by the member, so the
 * record detail asks one question for the author of the message it is showing,
 * and the chatbot asks the same question for whoever the conversation is about.
 */

import { os } from "@orpc/server"
import { z } from "zod"
import type { PluginContext } from "../../core/plugins.js"
import { definePlugin } from "../../core/plugins.js"
import { UserSummaryRepository } from "./repository.js"
import { LlmSummaryWriter } from "./writer.js"

export interface UserSummaryService {
	repository: UserSummaryRepository
	writer: LlmSummaryWriter
}

/** Build the service. Never opens a connection; every call is lazy. */
export function createUserSummaryService({
	db,
}: PluginContext): UserSummaryService {
	return {
		repository: new UserSummaryRepository(db),
		writer: new LlmSummaryWriter(),
	}
}

export function createUserSummaryRouter(service: UserSummaryService) {
	return {
		/**
		 * The last N days for one member, newest first.
		 *
		 * An empty list is a real answer: it means this member has no summary in
		 * the window, which is what a member who never posted looks like. It is
		 * NOT the same as "this member was clean", and the panel says so.
		 */
		latest: os
			.input(
				z.object({
					userId: z.string().min(1),
					guildId: z.string().optional(),
					limit: z.coerce.number().int().positive().max(30).default(7),
				}),
			)
			.handler(async ({ input }) => {
				const summaries = await service.repository.latest({
					userId: input.userId,
					guildId: input.guildId,
					limit: input.limit,
				})
				return { userId: input.userId, summaries }
			}),
		/**
		 * Operator health: is the summariser producing rows, and how far behind.
		 *
		 * `newestDay` is the honest "when did this last work" signal. A cron that
		 * stopped three days ago is invisible in a row count.
		 */
		status: os.handler(async () => {
			const status = await service.repository.status()
			return {
				...status,
				// Which model wrote the stored sentences, so a summary that reads
				// wrong can be traced to a model change rather than to the data.
				model: service.writer.modelLabel,
			}
		}),
	}
}

export const userSummaryPlugin = definePlugin({
	createService: createUserSummaryService,
	createRouter: createUserSummaryRouter,
})
