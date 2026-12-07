import { DatabaseError, errorMessage } from "../errors/index.js"
import { createChildLogger } from "../logger/index.js"
import { initializeDatabase } from "./drizzle.js"
import { runMigrations } from "./migrate.js"

const logger = createChildLogger("database")

/** Run migrations then open the PostgreSQL pool.
 *
 *  Exported because `main()` in `index.ts` runs it as the FIRST startup step,
 *  before the HTTP surface can accept a connection — see the comment there for
 *  why the order matters. `initializeDiscordGateway` still asks for it too, so
 *  the gateway stays independently bootable when run on its own. The moderation
 *  worker deliberately does NOT: it starts after `main()` has migrated, and a
 *  third pass over the same advisory lock on every boot bought nothing.
 *
 *  Both callers are safe: `runMigrations` serialises on an advisory lock, and
 *  `initializeDatabase` returns the existing handle rather than opening a
 *  second pool.
 */
export async function connectDatabase(): Promise<void> {
	try {
		logger.info("running database migrations")
		await runMigrations()

		logger.info("Initializing database")
		await initializeDatabase()
		logger.info("PostgreSQL database initialized")
	} catch (err) {
		logger.error(
			{ err, errorMsg: errorMessage(err) },
			"Failed to initialize database",
		)
		throw new DatabaseError(
			`Database initialization failed: ${errorMessage(err)}`,
		)
	}
}
