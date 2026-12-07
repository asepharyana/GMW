/** health: feature implementation and public API in one module. */

import type { SQL } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { Hono } from "hono"
import { collectDefaultMetrics, register } from "prom-client"
import { gatewayStatusSnapshot } from "../core/discord/health/index.js"
import { createChildLogger } from "../core/logger/index.js"
import { renderMetrics } from "../core/metrics/index.js"
import type { PluginContext } from "../core/plugins.js"

// Repository

const logger = createChildLogger("health.repository")

/**
 * The database handle, narrowed to what a repository actually needs.
 *
 * Deliberately structural rather than the concrete Drizzle type: a repository
 * declares "I can run a query", and a test passes an object with `execute`. That
 * is what makes a repository unit-testable without Postgres — the alternative
 * (calling the process-global `getDatabase()`) throws unless
 * `initializeDatabase()` ran first, which is why every repository test in this
 * suite needs a live database today.
 */
export interface QueryExecutor {
	execute(query: SQL): Promise<unknown>
}

export class HealthRepository {
	constructor(private readonly db: QueryExecutor) {}
	async checkDatabaseConnection() {
		try {
			logger.debug("Running database health check")
			// Drizzle's `sql` template, not Prisma's `$queryRaw`. This endpoint is
			// what deploy-direct.sh probes on every deploy, so it is the first query
			// ported off Prisma (P1a) — retiring Prisma can no longer break deploys.
			await this.db.execute(sql`SELECT 1`)
			logger.debug("Database health check passed")
			return { connected: true }
		} catch (err: unknown) {
			const message = err instanceof Error ? err.message : String(err)
			logger.error({ error: message }, "Database health check failed")
			return { connected: false, error: message }
		}
	}
}

// Service

/**
 * The composition point for this module.
 *
 * Services take their collaborators as constructor arguments, so a test can
 * pass fakes without touching a module-level singleton. The real graph is
 * built once in `app/composition.ts`.
 */
export interface HealthCheck {
	status: "healthy" | "degraded"
	timestamp: number
	database?: {
		connected: boolean
		error?: string
	}
}

export class HealthService {
	constructor(private readonly repository: HealthRepository) {}
	async getHealth(verbose = false): Promise<HealthCheck> {
		const dbStatus = await this.repository.checkDatabaseConnection()
		return {
			status: dbStatus.connected ? "healthy" : "degraded",
			timestamp: Date.now(),
			...(verbose && {
				database: dbStatus,
			}),
		}
	}
}

// HTTP endpoints

// Initialize default Node.js runtime metrics (event loop lag, memory, GC, etc.)
// Called once at module load, not per-request.
collectDefaultMetrics()

/**
 * Infra-only endpoints. Was an Express `Router` mounted with
 * `app.use("/api", …)`; Hono mounts a sub-app with `app.route("/api", …)`, so
 * paths inside it are written without the prefix.
 *
 * Everything here answers a machine on loopback — the deploy script's probes,
 * Prometheus, and the ops watchdog. None of it is part of the dashboard API,
 * which is what `/trpc` is for.
 */
export function createHealthRoutes(useCases: { health: HealthService }) {
	return (
		new Hono()
			// GET /api/health — 200 healthy / 503 degraded.
			//
			// DATABASE ONLY, and that is deliberate. `deploy-direct.sh` gates every
			// deploy on this returning 200, and `src/index.ts` deliberately keeps the
			// HTTP surface up when Discord login fails so an operator can still reach
			// the dashboard and see why. Making a dead gateway turn this into a 503
			// would fail deploys for a fault that is already visible on the dashboard,
			// and would leave the service "unhealthy" for a condition it is designed
			// to survive. Gateway health is reported separately, at
			// `/api/discord/status`, where a caller can weigh it.
			//
			// `verbose` is read off the raw query string rather than a parsed object,
			// matching the Express version's `req.query.verbose === "true"` exactly:
			// only that literal string opts in.
			.get("/health", async (c) => {
				const verbose =
					new URL(c.req.url).searchParams.get("verbose") === "true"
				const result = await useCases.health.getHealth(verbose)
				return c.json(result, result.status === "healthy" ? 200 : 503)
			})
			// GET /api/discord/status — the gateway's own view of its connection.
			//
			// This REPLACES an authenticated `GET /users/@me` probe the ops watchdog
			// used to fire every five minutes from this box. That probe was a
			// datacenter IP making a user-token REST call on a timer with no gateway
			// session behind it — indistinguishable from a selfbot, and a good way to
			// get the account it was guarding banned. The connection it was trying to
			// verify is right here, already authenticated, so this endpoint just
			// reports it. No outbound request, no credential used.
			//
			// Always 200: this is a report, not a verdict. The caller decides what is
			// degraded, because only it knows the boot grace period and the backlog
			// it is willing to tolerate.
			.get("/discord/status", (c) => c.json(gatewayStatusSnapshot()))
			// GET /api/metrics — the ONE Prometheus scrape endpoint.
			//
			// Two registries, one document: prom-client's (runtime defaults plus
			// whatever it collects) and this process's own `bete_*` pipeline
			// gauges. The latter used to be served from a second HTTP server on
			// `METRICS_PORT` in a hand-rolled text format, so a scrape had to know
			// which endpoint carried which metric. They are concatenated here
			// instead — both are Prometheus text, and `bete_` cannot collide with a
			// prom-client name.
			.get("/metrics", async (c) => {
				c.header("Content-Type", register.contentType)
				const own = renderMetrics()
				return c.text(`${await register.metrics()}${own}`)
			})
	)
}

// Plugin registration

export const healthPlugin = {
	createService: ({ db }: PluginContext) =>
		new HealthService(new HealthRepository(db)),
	createRoutes: createHealthRoutes,
}
