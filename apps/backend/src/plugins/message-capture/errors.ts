/** message-capture error handling and the shared thread condition. */

import { eq, or, type SQL } from "drizzle-orm"
import { messagesTable } from "../../core/database/schema.js"
import type { Logger } from "../../core/logger/index.js"

// ─── Shared Helpers ──────────────────────────────────────────────────────────
export function channelOrThreadCondition(
	channelId: string,
	table?: {
		channel_id: any
		thread_id: any
	},
): SQL {
	const t = table ?? messagesTable
	return or(eq(t.channel_id, channelId), eq(t.thread_id, channelId)) as SQL
}

/**
 * Run a repository operation; if it throws, log `message` with `context` and
 * the error text, then rethrow the ORIGINAL error. Callers still see the same
 * exception — this only removes the identical try/catch/log/rethrow wrapper
 * every query method used to carry.
 */
export async function withErrorLog<T>(
	logger: Logger,
	context: Record<string, unknown>,
	message: string,
	operation: () => Promise<T>,
): Promise<T> {
	try {
		return await operation()
	} catch (error) {
		logger.error(
			{
				...context,
				error: error instanceof Error ? error.message : String(error),
			},
			message,
		)
		throw error
	}
}
