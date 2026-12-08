import "dotenv/config"
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres"
import { migrate as migratePostgres } from "drizzle-orm/node-postgres/migrator"
import { createChildLogger } from "../logger/index.js"
import { initializeDatabase, withDatabaseClient } from "./drizzle.js"
import * as schema from "./schema.js"

const logger = createChildLogger("migrate")

// Advisory-lock pair that serialises migration runs.
//
// Drizzle's migrator is not safe against itself, so the lock is what makes
// `runMigrations()` safe to call more than once concurrently. Two callers remain
// on a real boot: `main()` (`connectDatabase`, first thing) and
// `initializeDiscordGateway` (`connectDatabase` again, so the gateway can also
// boot on its own). Both are idempotent — the second finds the ledger already
// current — but they can overlap with a peer process during a rolling restart,
// which is the case this lock exists for.
const MIGRATION_LOCK_KEY_1 = 2026
const MIGRATION_LOCK_KEY_2 = 531

/**
 * Apply the Drizzle migrations.
 *
 * This used to be 441 lines. The extra bulk was a reconciliation layer that
 * decided what to do about PRE-EXISTING databases — it inspected the live
 * schema against a hand-maintained sentinel list, seeded `-reconciled` markers
 * into `__drizzle_migrations`, and rolled stale markers back.
 *
 * All of that existed to answer one question: "which of the 28 incremental
 * migrations has this legacy database already had applied?" That question is
 * gone. `drizzle/migrations/0000_baseline.sql` is the whole schema, so a
 * database is either fully migrated (one row in the ledger) or untouched (no
 * rows), and Drizzle's own "apply everything newer than MAX(created_at)" rule
 * handles both without help.
 *
 * Deleting the reconciler is not only a simplification. Its own comments record
 * that it twice marked a migration applied WITHOUT running it, leaving
 * production healthy against a schema with no `verdicts` table. That class of
 * bug cannot exist when there is a single migration to be wrong about.
 *
 * Consequence to be aware of: a database built by the OLD migration chain cannot
 * be migrated onto — it has to be rebuilt once. `scripts/reset-data.sh` does
 * that, and it is a manual operation: deploys never touch data.
 *
 * IMPORTANT — this leaves the pool OPEN.
 *
 *   It used to close the pool in a `finally`, on the assumption that migration
 *   was a standalone CLI concern. That assumption stopped being true when
 *   Discord capture and the moderation worker moved into this same process:
 *   both run after migrations, both use this pool, and `closeDatabase()` nulls
 *   the module singleton as well as ending the pool. So every later `getPool()`
 *   threw "Database not initialized. Call initializeDatabase() first." —
 *   production lost message capture, the moderation worker, the verdict notifier
 *   and the auto-delete enforcer, while the dashboard stayed green because it
 *   reads through Prisma. Captured in prod logs at deploy a6105760.
 *
 *   Lifecycle is now the caller's: whoever opens the pool closes it, which is
 *   what shutdown() in index.ts already does via closeDrizzleDatabase().
 */
export async function runMigrations(): Promise<void> {
	try {
		logger.info("Starting PostgreSQL migrations")
		await initializeDatabase()

		await withDatabaseClient(async (client) => {
			const db = drizzlePostgres(client, { schema })

			await client.query("SELECT pg_advisory_lock($1, $2)", [
				MIGRATION_LOCK_KEY_1,
				MIGRATION_LOCK_KEY_2,
			])

			try {
				// Monkey-patch client.query to intercept and ignore Drizzle's
				// hardcoded schema creation, which fails in PG15+ restricted public schemas.
				const originalQuery = client.query
				client.query = (async (...args: any[]) => {
					const queryText = args[0]
					const text =
						typeof queryText === "string" ? queryText : queryText?.text
					if (
						text &&
						typeof text === "string" &&
						text.includes('CREATE SCHEMA IF NOT EXISTS "public"')
					) {
						return {
							rows: [],
							command: "CREATE",
							rowCount: 0,
							oid: 0,
							fields: [],
						}
					}
					return Function.prototype.apply.call(originalQuery, client, args)
				}) as typeof client.query

				try {
					await migratePostgres(db, {
						migrationsFolder: "./drizzle/migrations",
						migrationsSchema: "public",
					})

					// Ensure newly added non-breaking tables exist on databases that
					// already ran 0000_baseline.
					await client.query(`
						CREATE TABLE IF NOT EXISTS public.media_vision_cache (
							fingerprint text NOT NULL,
							description text NOT NULL,
							resolved_at bigint NOT NULL,
							hit_count integer DEFAULT 0 NOT NULL,
							CONSTRAINT media_vision_cache_pkey PRIMARY KEY (fingerprint)
						);
						CREATE INDEX IF NOT EXISTS idx_media_vision_cache_resolved_at
						ON public.media_vision_cache USING btree (resolved_at);
					`)

					// User daily summaries. Same reason as the table above: a
					// database that already stamped 0000_baseline gets this
					// table from here, not from the numbered migration.
					//
					// The Hindsight cursor table (`memory_sync_state`) is
					// dropped in the same breath: its writer is gone, and a
					// table nothing writes reads as a broken writer to the
					// next person who finds it.
					await client.query(`
						CREATE TABLE IF NOT EXISTS public.user_daily_summaries (
							user_id text NOT NULL,
							guild_id text NOT NULL,
							day text NOT NULL,
							username text NOT NULL,
							summary text NOT NULL,
							message_count integer NOT NULL,
							deleted_count integer DEFAULT 0 NOT NULL,
							clean_count integer DEFAULT 0 NOT NULL,
							error_count integer DEFAULT 0 NOT NULL,
							channel_count integer DEFAULT 0 NOT NULL,
							top_categories text[] DEFAULT '{}'::text[] NOT NULL,
							top_flags text[] DEFAULT '{}'::text[] NOT NULL,
							model text,
							created_at bigint NOT NULL,
							updated_at bigint NOT NULL,
							CONSTRAINT user_daily_summaries_pkey
								PRIMARY KEY (user_id, guild_id, day)
						);
						CREATE INDEX IF NOT EXISTS idx_user_daily_summaries_guild_day
						ON public.user_daily_summaries USING btree (guild_id, day);
						CREATE INDEX IF NOT EXISTS idx_user_daily_summaries_user_day
						ON public.user_daily_summaries USING btree (user_id, day);
						DROP TABLE IF EXISTS public.memory_sync_state;
					`)
				} finally {
					client.query = originalQuery
				}
			} finally {
				await client.query("SELECT pg_advisory_unlock($1, $2)", [
					MIGRATION_LOCK_KEY_1,
					MIGRATION_LOCK_KEY_2,
				])
			}
		})

		logger.info("PostgreSQL migrations completed successfully")
	} catch (error) {
		logger.error(
			{ error: error instanceof Error ? error.message : String(error) },
			"Migration failed",
		)
		throw error
	}
}
