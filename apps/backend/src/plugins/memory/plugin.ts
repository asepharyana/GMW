/**
 * memory: the Hindsight bank as a feature — read paths, and the writer hook.
 *
 * The bank is a zero-LLM one: `retain_extraction_mode: "chunks"` with
 * observations off, so the only model calls are the self-hosted embedding
 * endpoint and the local ONNX reranker. Nothing here may call a chat model.
 *
 * Write and read are gated separately (`HINDSIGHT_WRITE`, `HINDSIGHT_RECALL`),
 * because the honest deployment order is: backfill first, ship the reader
 * second. A reader pointed at an empty bank returns "nothing matched", which
 * looks identical to "no such precedent exists" — so recall must not go live
 * before there is something to recall.
 */

import { os } from "@orpc/server"
import { z } from "zod"
import type { DatabaseHandle } from "../../core/database/handle.js"
import type { PluginContext } from "../../core/plugins.js"
import { definePlugin } from "../../core/plugins.js"
import { MemoryBank } from "./bank.js"
import { MemoryClient } from "./client.js"
import { MemoryRecall, toSimilarVerdicts } from "./recall.js"

export interface MemoryService {
	client: MemoryClient
	bank: MemoryBank
	recall: MemoryRecall
	/** Whether the writer is armed. Read by the post-verdict hook. */
	writeEnabled: boolean
}

/** Build the service. Never opens a connection; every call is lazy. */
export function createMemoryService({
	db,
	config,
}: PluginContext): MemoryService {
	const client = new MemoryClient({
		url: config.HINDSIGHT_URL,
		bank: config.HINDSIGHT_BANK,
		timeoutMs: config.HINDSIGHT_TIMEOUT_MS,
		minRerank: config.HINDSIGHT_MIN_RERANK,
	})
	return {
		client,
		// The bank repository needs the full schema for its joins; the plugin
		// context's handle is structural, so narrow it where Drizzle needs it.
		bank: new MemoryBank(db as never, client),
		recall: new MemoryRecall(client, config.HINDSIGHT_RECALL),
		writeEnabled: config.HINDSIGHT_WRITE,
	}
}

export function createMemoryRouter(service: MemoryService) {
	const statusSchema = z.enum(["deleted", "flagged", "clean"])
	return {
		/**
		 * Precedents for one message. Fail-open: `used: false` tells the panel
		 * to show nothing rather than to claim there is no precedent.
		 *
		 * `status` is a real choice, not a filter: a member asking "kenapa
		 * pesan gue dihapus" wants `deleted`, and the same member asking
		 * "emang ini gak boleh?" wants `clean` — a near-identical message the
		 * guild left up is the answer that can exonerate them.
		 */
		similar: os
			.input(
				z.object({
					messageId: z.string().min(1),
					query: z.string().min(1).max(2000),
					guildId: z.string().optional(),
					status: statusSchema.default("deleted"),
					limit: z.coerce.number().int().positive().max(10).default(3),
				}),
			)
			.handler(async ({ input }) => {
				const outcome = await service.recall.similarToMessage({
					messageId: input.messageId,
					query: input.query,
					guildId: input.guildId,
					statuses: [input.status],
					limit: input.limit,
				})
				return {
					used: outcome.used,
					enabled: service.recall.isEnabled,
					status: input.status,
					results: toSimilarVerdicts(outcome),
				}
			}),
		/** Bank health, for the operator: is it reachable, is it growing. */
		status: os.handler(async () => {
			const stats = await service.client.stats()
			return {
				enabled: service.recall.isEnabled,
				writeEnabled: service.writeEnabled,
				reachable: stats !== null,
				documents: stats?.documents ?? null,
				// A zero-LLM bank never consolidates, so observations must stay
				// at 0 and `last_consolidated_at` at null forever. Gate on THESE,
				// never on `pending_consolidation`, which never reaches zero in
				// this shape and is cosmetic.
				observations: stats?.observations ?? null,
				lastConsolidatedAt: stats?.lastConsolidatedAt ?? null,
			}
		}),
	}
}

export const memoryPlugin = definePlugin({
	createService: createMemoryService,
	createRouter: createMemoryRouter,
})

export type { DatabaseHandle }
export { MemoryBank, MemoryClient, MemoryRecall }
