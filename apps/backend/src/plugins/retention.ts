/** retention: feature implementation and public API in one module. */

import { inArray, lt } from "drizzle-orm"
import type { NodePgDatabase } from "drizzle-orm/node-postgres"
import type { DatabaseHandle } from "../core/database/handle.js"
import type * as schema from "../core/database/schema.js"
import {
	attachmentsTable,
	messagesTable,
	userDailySummariesTable,
} from "../core/database/schema.js"
import { createChildLogger } from "../core/logger/index.js"
import type { PluginContext } from "../core/plugins.js"

// Repository

const logger = createChildLogger("retention.repository")

/** DB handle typed with the full schema so table/column refs resolve. */
type GatewayDatabase = NodePgDatabase<typeof schema>

/** Tables eligible for retention cleanup: string `id` + numeric `created_at`. */
type RetentionTable = typeof messagesTable | typeof attachmentsTable

type RetentionTimestampColumn =
	| typeof messagesTable.created_at
	| typeof attachmentsTable.created_at

const MS_PER_DAY = 24 * 60 * 60 * 1000

const BATCH_LIMIT = 1000

/**
 * Deletes rows that have aged past the retention window.
 *
 * Extracted from `retention.ts`, which used to hold the
 * Drizzle query and open the handle with the process-global `getDatabase()`.
 * The scheduling and the `days` policy stay in the feature service; only the
 * table selection and the SQL live here, which is what keeps the use-case free
 * of `drizzle-orm` and of `messagesTable`/`attachmentsTable`.
 */
export class RetentionRepository {
	constructor(private readonly db: DatabaseHandle) {}
	/** No-op when `days` is unset or `<= 0`; otherwise sweep `messages`. */
	pruneMessages(days: number | undefined): Promise<void> {
		return this.prune(messagesTable, messagesTable.created_at, days, "messages")
	}
	/** No-op when `days` is unset or `<= 0`; otherwise sweep `attachments`. */
	pruneAttachments(days: number | undefined): Promise<void> {
		return this.prune(
			attachmentsTable,
			attachmentsTable.created_at,
			days,
			"attachments",
		)
	}
	/**
	 * Delete daily summaries older than `days`.
	 *
	 * Deliberately NOT routed through `prune()`: that helper assumes a table
	 * with a string `id` and a numeric `created_at`, and this table has neither —
	 * its key is `(user_id, guild_id, day)` and its period is `day`, a
	 * `YYYY-MM-DD` string. Comparing `day` rather than a write timestamp is also
	 * the correct rule: a day backfilled today still describes an old period, and
	 * keying retention off the write time would keep it forever.
	 */
	async pruneSummaries(days: number | undefined): Promise<void> {
		if (!days || days <= 0) {
			logger.debug("Retention disabled for user_daily_summaries")
			return
		}
		const now = new Date()
		const cutoffDate = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() - days,
		)
		const cutoff = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, "0")}-${String(cutoffDate.getDate()).padStart(2, "0")}`
		const db = this.db as unknown as GatewayDatabase
		try {
			const deleted = await db
				.delete(userDailySummariesTable)
				.where(lt(userDailySummariesTable.day, cutoff))
				.returning({ user_id: userDailySummariesTable.user_id })
			if (deleted.length > 0) {
				logger.info(
					{ count: deleted.length, days, cutoff },
					"Deleted expired user_daily_summaries",
				)
			}
		} catch (err) {
			logger.error({ err }, "Failed to delete expired user_daily_summaries")
		}
	}
	/**
	 * Delete rows older than `days`, in batches of up to `BATCH_LIMIT` ids.
	 *
	 * A failed DELETE is logged and swallowed, not rethrown: the scheduler that
	 * calls this runs on an interval, and one bad batch must not stop the next.
	 */
	private async prune(
		table: RetentionTable,
		timestampField: RetentionTimestampColumn,
		days: number | undefined,
		label: string,
	): Promise<void> {
		if (!days || days <= 0) {
			logger.debug({ label }, `Retention disabled for ${label}`)
			return
		}
		const cutoff = Date.now() - days * MS_PER_DAY
		const db = this.db as unknown as GatewayDatabase
		const expired = await db
			.select({ id: table.id })
			.from(table)
			.where(lt(timestampField, cutoff))
			.limit(BATCH_LIMIT)
		if (expired.length === 0) {
			logger.debug({ label }, `No expired ${label} found`)
			return
		}
		logger.info({ count: expired.length, label }, `Found expired ${label}`)
		try {
			await db.delete(table).where(
				inArray(
					table.id,
					expired.map((r) => r.id),
				),
			)
			logger.info({ count: expired.length, label }, `Deleted expired ${label}`)
		} catch (err) {
			logger.error({ err, label }, `Failed to delete expired ${label}`)
		}
	}
}

// Retention scheduler

const retentionLogger = createChildLogger("retention")

/** How often the sweep runs, and how long each table is kept. */
export interface RetentionSettings {
	/** Milliseconds between sweeps. */
	intervalMs: number
	/** Days of `messages` to keep. Unset or `<= 0` disables that sweep. */
	messagesDays?: number
	/** Days of `attachments` to keep. Unset or `<= 0` disables that sweep. */
	attachmentsDays?: number
	/** Days of `user_daily_summaries` to keep. Unset or `<= 0` keeps them. */
	summariesDays?: number
}

export interface RetentionDeps {
	retention: RetentionRepository
	settings: RetentionSettings
}

/**
 * Periodic delete of captured rows older than the retention window.
 *
 * This file owns the *policy* — how often to sweep and how far back to keep —
 * and nothing else. The SQL, the batching and the row-level logging live in
 * `RetentionRepository`, which is what keeps `drizzle-orm` and the Drizzle
 * table objects out of the application layer.
 *
 * A tick that throws is logged and dropped: the interval keeps running, so a
 * transient database error does not silently end retention forever.
 */
export function startRetentionCleanup({
	retention,
	settings,
}: RetentionDeps): () => Promise<void> {
	const { intervalMs, messagesDays, attachmentsDays, summariesDays } = settings
	retentionLogger.info(
		{ intervalMs, messagesDays, attachmentsDays, summariesDays },
		"Starting retention cleanup scheduler",
	)
	async function runCleanupTick(): Promise<void> {
		await retention.pruneMessages(messagesDays)
		await retention.pruneAttachments(attachmentsDays)
		await retention.pruneSummaries(summariesDays)
	}
	let stopped = false
	let inFlight: Promise<void> | undefined
	function tick(): void {
		if (stopped || inFlight) return
		inFlight = runCleanupTick()
			.catch((error) =>
				retentionLogger.error({ error }, "Retention cleanup tick failed"),
			)
			.finally(() => {
				inFlight = undefined
			})
	}
	tick()
	const timer = setInterval(tick, intervalMs)
	timer.unref?.()
	return async () => {
		stopped = true
		clearInterval(timer)
		await inFlight
	}
}

// Plugin registration

export const retentionPlugin = {
	createService: ({ db, config }: PluginContext) => ({
		retention: new RetentionRepository(db),
		settings: {
			intervalMs: config.RETENTION_CLEANUP_INTERVAL_MS,
			messagesDays: config.RETENTION_MESSAGES_DAYS,
			attachmentsDays: config.RETENTION_ATTACHMENTS_DAYS,
			summariesDays: config.RETENTION_SUMMARIES_DAYS,
		},
	}),
	start: startRetentionCleanup,
}
