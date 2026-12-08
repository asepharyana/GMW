/**
 * GMW — one process.
 *
 * ## Why this file replaced two
 *
 * The service used to be three: `backend` (HTTP + oRPC + WS), `discord-gateway`
 * (selfbot capture) and `discord-gateway-worker` (the LLM loop). They were
 * separate for two reasons, and only one of them still holds.
 *
 * The split that mattered: the moderation worker holds a pg Pool and nothing
 * else. A slow or failing model can therefore never stall message capture, and
 * a worker killed mid-batch loses nothing — its claims live in Postgres with a
 * lease, so a peer or the next boot reclaims them. THAT separation is kept,
 * because it is a correctness property, not a deployment convenience.
 *
 * The split that no longer holds: the gateway and the HTTP server shared a
 * database, a Redis bus, and nine hand-duplicated `shared/` files that had
 * already drifted — the gateway's `pool.ts` had `attachPoolHandlers`, the
 * backend's did not, so a routine pg reconnect killed the HTTP process and
 * nothing killed the gateway. Three systemd units, two wrappers and a Redis round
 * trip existed only to carry that duplication.
 *
 * ## What runs here
 *
 *   1. HTTP + /ws + /trpc          — the dashboard surface
 *   2. Discord selfbot capture     — the gateway's client and capture modules
 *   3. Moderation worker           — in-process, but still leased in Postgres
 *   4. Prometheus metrics          — the backend's registry plus the gateway's
 *                                   own gauges, now in one process
 *
 * The worker starts LAST and its failure is not fatal. Before the merge a dead
 * worker meant moderation silently stopped while everything looked healthy;
 * here that is logged loudly and the process keeps serving capture and the
 * dashboard, because a process that exits takes the dashboard down too, and a
 * dashboard that is down hides the fact that moderation is down.
 *
 * ## Shutdown ordering
 *
 * Reverse of startup, each step individually guarded: HTTP first so no new
 * reads start, then the Discord client so no new events are captured, then the
 * worker so in-flight verdicts are released for a peer, then the pools.
 */

import type { Server } from "node:http"
import { initializeDiscordGateway } from "./app/gateway/bootstrap.js"
import { startHttpServer, stopHttpSurface } from "./app/http/server.js"
import { config } from "./core/config/index.js"
import { connectDatabase } from "./core/database/connect.js"
import { closeDrizzleDatabase, getDatabase } from "./core/database/drizzle.js"
import { createChildLogger } from "./core/logger/index.js"
import { stopRedisBridge as stopEventBridge } from "./core/redis/redis-bridge.js"
import { startModerationWorker } from "./plugins/ai-moderation/index.js"
import {
	LlmSummaryWriter,
	startUserSummarizer,
	UserSummaryRepository,
} from "./plugins/user-summary/index.js"

const logger = createChildLogger("gmw")

let httpServer: Server | undefined
let shuttingDown = false

/** Set by the gateway bootstrap so shutdown can destroy the Discord client. */
let destroyDiscordClient: (() => Promise<void>) | undefined
/** Set by the worker bootstrap so shutdown can release its claims. */
let stopWorker: (() => Promise<void>) | undefined
/** Set by the summariser so shutdown can await an in-flight day. */
let stopUserSummarizer: (() => Promise<void>) | undefined

async function main(): Promise<void> {
	logger.info("Starting GMW — HTTP + Discord capture + moderation")

	// 0. Migrate BEFORE the surface accepts a connection.
	//
	//    The database can legitimately be empty on a fresh host — the schema is
	//    created here, not by a deploy step — so there is a window where tables
	//    do not exist yet. Serving through that window is not merely untidy: the
	//    dashboard is a long-lived WebSocket client that reconnects on its own,
	//    so it arrives within milliseconds of the listener opening and
	//    `sendInitialStates` reads `ui_state` against a schema that does not
	//    exist yet — `relation "ui_state" does not exist`.
	//
	//    The migration used to run as a side effect of step 2, i.e. after the
	//    HTTP surface was already listening. It is now its own first step, and
	//    a failure is FATAL: coming up with no schema serves errors to every
	//    request, whereas exiting lets systemd (Restart=always) retry.
	try {
		await connectDatabase()
	} catch (err) {
		logger.error({ err }, "Database migration failed — refusing to serve")
		throw err
	}

	// 1. The dashboard surface. If this fails there is nothing useful to
	//    serve, so the process must not come up half-alive.
	httpServer = await startHttpServer()
	logger.info("HTTP surface ready")

	// 2. Discord capture. A bad token or unreachable Discord is a real outage,
	//    but it must not take the HTTP surface with it — the dashboard is how an
	//    operator finds out why. So this failure is logged, not fatal.
	try {
		destroyDiscordClient = await initializeDiscordGateway()
	} catch (err) {
		logger.error(
			{ err },
			"Discord capture failed to start — the dashboard stays up, but no messages will be captured",
		)
	}

	// 3. The moderation worker. Same reasoning: no LLM key means no verdicts,
	//    not no dashboard.
	try {
		stopWorker = await startModerationWorker()
	} catch (err) {
		logger.error(
			{ err },
			"Moderation worker failed to start — capture continues, but no verdicts will be written",
		)
	}

	// 4. The daily member summariser. Started LAST and never fatal: a summary
	//    is an augmentation, and a summariser that cannot reach the model must
	//    not cost capture, verdicts or the dashboard. When
	//    `USER_SUMMARY_ENABLED` is false this is a no-op that logs why, so an
	//    operator reading the startup log can tell "off" from "broken".
	try {
		const repository = new UserSummaryRepository(getDatabase())
		stopUserSummarizer = startUserSummarizer({
			repository,
			writer: new LlmSummaryWriter(),
			settings: {
				enabled: config.USER_SUMMARY_ENABLED,
				intervalMs: config.USER_SUMMARY_INTERVAL_MS,
				concurrency: config.USER_SUMMARY_CONCURRENCY,
				maxBackfillDays: config.USER_SUMMARY_MAX_BACKFILL_DAYS,
			},
		})
	} catch (err) {
		logger.error(
			{ err },
			"User summariser failed to start — verdicts are still written, but no daily summaries will be produced",
		)
	}

	logger.info("GMW ready")
}

async function shutdown(signal: string): Promise<void> {
	if (shuttingDown) return
	shuttingDown = true
	logger.info({ signal }, "Shutting down gracefully")

	// Failsafe: graceful shutdown must never hang the process forever.
	// The WebSocket and keep-alive sockets that used to deadlock step one are
	// released inside `stopHttpSurface`, so what is left to wait for is an
	// in-flight request — but one stuck connection would still leave the
	// process zombie, and systemd (Restart=always) can never revive that.
	const forceExitTimer = setTimeout(() => {
		logger.error({ signal }, "Graceful shutdown timed out; forcing exit")
		process.exit(1)
	}, 10_000)
	forceExitTimer.unref?.()

	// Each step is guarded independently: one failure must not strand the rest.
	// The order is the reverse of startup.
	await guard("stop accepting HTTP connections", async () => {
		if (!httpServer) return
		await stopHttpSurface(httpServer)
	})

	await guard("stop Discord capture", async () => {
		await destroyDiscordClient?.()
	})

	await guard("stop the moderation worker", async () => {
		await stopWorker?.()
	})

	await guard("stop the user summariser", async () => {
		// Awaits an in-flight day so a deploy does not abandon a round of model
		// calls whose results have not been written yet.
		await stopUserSummarizer?.()
	})

	await guard("stop the Redis event bridge", async () => {
		// The event bridge drops its connection synchronously before awaiting,
		// so it cannot hang the shutdown when Redis is unreachable. See the
		// comment on `disconnectEventSubscriber` for why a plain `quit()` is not
		// enough on its own.
		await stopEventBridge().catch((err) =>
			logger.warn({ err }, "Error stopping event bridge"),
		)
	})

	await guard("close database pool", async () => {
		// One handle now. This closed two pools — the Prisma client the dashboard
		// read through, and the Drizzle pool the gateway wrote through — both
		// against the same database, so half of that was redundant.
		await closeDrizzleDatabase().catch((err) =>
			logger.warn({ err }, "closing Drizzle pool"),
		)
	})

	clearTimeout(forceExitTimer)
	logger.info("Graceful shutdown completed")
	process.exit(0)
}

/** Run one shutdown step, logging and continuing if it throws. */
async function guard(label: string, fn: () => Promise<void>): Promise<void> {
	try {
		await fn()
	} catch (err) {
		logger.error({ err, step: label }, "Shutdown step failed — continuing")
	}
}

process.on("SIGINT", () => void shutdown("SIGINT"))
process.on("SIGTERM", () => void shutdown("SIGTERM"))

process.on("uncaughtException", (err) => {
	logger.error({ err }, "Uncaught exception")
	void shutdown("uncaughtException")
})

process.on("unhandledRejection", (reason) => {
	logger.error({ reason }, "Unhandled rejection")
	void shutdown("unhandledRejection")
})

void main().catch((err) => {
	logger.error({ err }, "Failed to start GMW")
	process.exit(1)
})
