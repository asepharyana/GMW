/**
 * One lazily-built memory service for the whole process.
 *
 * The plugin registry hands a service to the oRPC routers, but two other
 * callers reach this feature without going through that registry: the
 * chatbot's tool dispatcher and the post-verdict hook, both of which already
 * use the process-global `getDatabase()`. Rather than construct a second
 * client with its own state, everything resolves through here.
 *
 * Lazy on purpose: importing the module opens nothing, and a process with
 * `HINDSIGHT_*` unset (or no bank running) stays healthy.
 */

import { config } from "../../core/config/index.js"
import { getDatabase } from "../../core/database/drizzle.js"
import type { MemoryService } from "./plugin.js"
import { createMemoryService } from "./plugin.js"

let cached: MemoryService | undefined

/** The process-wide service. Safe to call from anywhere, at any time. */
export function getMemoryService(): MemoryService {
	if (!cached) {
		cached = createMemoryService({
			// The plugin context types the handle structurally; the bank
			// repository needs the full Drizzle schema for its join.
			db: getDatabase() as never,
			config,
		})
	}
	return cached
}

/** Test seam: drop the singleton so the next call rebuilds from config. */
export function resetMemoryService(): void {
	cached = undefined
}
