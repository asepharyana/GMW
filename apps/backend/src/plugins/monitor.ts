/** monitor: feature implementation and public API in one module. */

import { sql } from "drizzle-orm"
import { config } from "../core/config/index.js"
import type { AnalysisQueueStatus } from "../core/contracts/moderation-types.js"
import { summarizeAttemptOutcomes } from "../core/contracts/moderation-types.js"
import { getDatabase, getDrizzlePool } from "../core/database/drizzle.js"
import type { EventBroadcaster } from "../core/events/index.js"
import type { Logger } from "../core/logger/index.js"
import { createChildLogger } from "../core/logger/index.js"
import { registerCollector, setGauge } from "../core/metrics/index.js"

// Weekly digest

const logger = createChildLogger("digest-scheduler")

// 7 days
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

let lastDigestTs: number = 0

/**
 * Weekly moderation digest for the public monitor channel (or webhook).
 * Fully automatic — no UI, no shadow mode. Queries the DB directly and posts
 * a compact embed to WEBHOOK_URLS. Read-only: never mutates moderation state.
 */
export async function runWeeklyDigest(now = Date.now()): Promise<void> {
	// Run at most once per week (guard against double-scheduling on restart).
	if (now - lastDigestTs < WEEK_MS) return
	lastDigestTs = now
	if (!config.WEBHOOK_URLS.length) {
		logger.warn("No WEBHOOK_URLS configured — skipping weekly digest")
		return
	}
	const since = now - WEEK_MS
	try {
		const db = getDatabase()
		// `allSettled`, not `all`. These four queries are independent, and under
		// `Promise.all` any one of them failing rejected the whole batch — which
		// is exactly how this digest came to post NOTHING at all when the
		// categories query hit a type error, rather than posting a digest with an
		// empty category list. A monitoring message that silently disappears is
		// worse than one with a gap in it, so each section now fails alone and
		// says so.
		const [trends, domains, channels, coverage] = await Promise.allSettled([
			// Top categories.
			//
			// `categories` is TEXT holding a JSON array, not a jsonb column, so
			// it needs the explicit cast — `jsonb_array_elements_text(text)`
			// does not exist, and because this sat inside a `Promise.all` the
			// type error failed the WHOLE digest, meaning it posted nothing at
			// all rather than posting with an empty category list.
			db.execute(sql`
        SELECT t.name, COUNT(*)::int AS c
        FROM moderation_actions a,
             jsonb_array_elements_text(a.categories::jsonb) AS t(name)
        WHERE a.created_at >= ${since} AND a.categories IS NOT NULL
        GROUP BY t.name ORDER BY c DESC LIMIT 5
      `),
			// Top flagged domains.
			//
			// There is no `content` column on `moderation_actions`: the flagged
			// text lives on the message, so the host scan joins `messages`.
			// `reason` and `evidence` stay in the concatenation because the
			// model's own citation often carries the URL.
			db.execute(sql`
        SELECT host, COUNT(*)::int AS c
        FROM (
          SELECT DISTINCT a.id,
            (regexp_matches(COALESCE(m.content,'') || ' ' || COALESCE(a.reason,'') || ' ' || COALESCE(a.evidence,''), 'https?://([^/\\s?#]+)', 'g'))[1] AS host
          FROM moderation_actions a
          LEFT JOIN messages m ON m.id = a.message_id
          WHERE a.created_at >= ${since}
        ) sub
        WHERE host IS NOT NULL
        GROUP BY host ORDER BY c DESC LIMIT 5
      `),
			// Top flagged channels
			db.execute(sql`
        SELECT COALESCE(NULLIF((m.metadata::jsonb -> 'channel' ->> 'channelName'), ''), m.channel_id) AS channel_name,
               COUNT(*)::int AS c
        FROM moderation_actions a
        LEFT JOIN messages m ON m.id = a.message_id
        WHERE a.created_at >= ${since} AND m.channel_id IS NOT NULL
        GROUP BY channel_name ORDER BY c DESC LIMIT 5
      `),
			// Coverage — same denominator as the dashboard's `getCoverage`:
			// `analysis_attempts`, not `ai_analysis_runs`. The latter was written
			// only by the pre-rewrite in-process pipeline and has had no writer
			// since, so this line read a permanently empty table and reported
			// "0% (0/0 runs completed)" every week while the worker was healthy.
			db.execute(sql`
        SELECT outcome AS status, COUNT(*)::int AS c
        FROM analysis_attempts
        WHERE created_at >= ${since}
        GROUP BY outcome
      `),
		])
		// Each section reports its own failure rather than taking the digest down.
		const rowsOf = (
			r: PromiseSettledResult<{
				rows: unknown[]
			}>,
		) =>
			r.status === "fulfilled"
				? (r.value.rows as Record<string, unknown>[])
				: []
		const sectionFailed = (
			r: PromiseSettledResult<unknown>,
			label: string,
		): void => {
			if (r.status === "rejected") {
				logger.warn({ err: r.reason, section: label }, "Digest section failed")
			}
		}
		sectionFailed(trends, "top categories")
		sectionFailed(domains, "top domains")
		sectionFailed(channels, "top channels")
		sectionFailed(coverage, "coverage")
		const topCats = rowsOf(trends).map((r) => `${r.name} (${r.c})`)
		const topDomains = rowsOf(domains).map((r) => `${r.host} (${r.c})`)
		const topChannels = rowsOf(channels).map(
			(r) => `${r.channel_name} (${r.c})`,
		)
		const counts: Record<string, number> = {}
		for (const r of rowsOf(coverage)) {
			counts[String(r.status)] = Number(r.c)
		}
		// One shared summariser with the dashboard, so the digest and the UI
		// cannot publish different coverage numbers for the same week.
		const {
			total,
			completed,
			coverage_rate: covRate,
		} = summarizeAttemptOutcomes(counts)
		const lines: string[] = []
		lines.push(`**GMW Weekly Moderation Digest** (last 7 days)`)
		lines.push("")
		lines.push(
			`Auto-mod coverage: ${covRate}% (${completed}/${total} runs completed)`,
		)
		lines.push(
			`**Top flagged categories:** ${topCats.length ? topCats.join(", ") : "—"}`,
		)
		lines.push(
			`**Top flagged domains:** ${topDomains.length ? topDomains.join(", ") : "—"}`,
		)
		lines.push(
			`**Top flagged channels:** ${topChannels.length ? topChannels.join(", ") : "—"}`,
		)
		lines.push("")
		lines.push(
			"_View full breakdowns at the moderation dashboard (public, read-only)._",
		)
		const body = JSON.stringify({
			username: "GMW Digest",
			avatar_url:
				"https://upload.wikimedia.org/wikipedia/commons/6/6a/Orange_tabby_cat_sitting_on_fallen_leaves-Hisashi-01A.jpg",
			content: null,
			embeds: [
				{
					title: "GMW Weekly Moderation Digest",
					description: lines.join("\n"),
					color: 0x38bdf8,
					timestamp: new Date().toISOString(),
				},
			],
		})
		for (const url of config.WEBHOOK_URLS) {
			try {
				const res = await fetch(url, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body,
					signal: AbortSignal.timeout(10000),
				})
				await res.body?.cancel()
				if (!res.ok) {
					logger.warn({ url, status: res.status }, "Digest webhook failed")
				}
			} catch (err) {
				logger.warn({ err }, "Digest webhook threw")
			}
		}
		logger.info("Weekly digest posted")
	} catch (err) {
		logger.error({ err }, "Weekly digest failed")
	}
}

/** Schedule the weekly digest. Runs on an interval; the guard inside
 * `runWeeklyDigest` ensures it only fires once per WEEK_MS.
 */
export function startDigestScheduler(
	intervalMs = 60 * 60 * 1000,
): () => Promise<void> {
	let stopped = false
	let inFlight: Promise<void> | undefined
	function tick(): void {
		if (stopped || inFlight) return
		inFlight = runWeeklyDigest()
			.catch((err) => logger.error({ err }, "Digest scheduler tick failed"))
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

// Pipeline metrics

/**
 * Queue metrics, read from Postgres instead of process memory.
 *
 * ## Why this queries the database
 *
 * v1 exported `getAnalysisQueueStatus()` from the scheduler, which answered
 * from a `Map` of pending conversations plus a few module-level counters.
 * Those numbers described THIS process only — so a restarted gateway reported
 * an empty queue while thousands of messages sat in `retry_wait`, and a
 * second worker was entirely invisible. Every gauge here is now a GROUP BY
 * over the queue itself, which is both the truth and visible to any process.
 *
 * The old gauges (per-lane request depth, Piscina thread counts, circuit
 * breaker state) are deliberately NOT reimplemented. The lanes, thread pools,
 * and breaker no longer exist, and a metric with no way to become non-zero is
 * worse than no metric.
 */
let pipelineMetricsRegistered = false

export function registerPipelineMetrics(logger: Logger): void {
	if (pipelineMetricsRegistered) return
	pipelineMetricsRegistered = true
	registerCollector(() => {
		void emitQueueGauges(logger)
	})
}

/**
 * One snapshot of the queue, read from Postgres.
 *
 * This is the single source for BOTH the Prometheus gauges and the
 * `analysis_queue_status` frame the dashboard's ribbon renders, so the ribbon
 * and the scrape can never disagree about the backlog.
 *
 * Every number is a GROUP BY over the queue itself. The pre-rewrite version
 * answered from a `Map` of pending conversations in one process, so a
 * restarted gateway reported an empty queue while thousands of messages sat in
 * `retry_wait`, and a second worker was entirely invisible.
 */
export interface QueueSnapshot {
	byState: Record<string, number>
	/** Retries whose `ready_for_work_at` has already passed. */
	retryOverdue: number
	/** Messages that exhausted their attempts and now await automatic recovery. */
	dead: number
}

export async function readQueueSnapshot(): Promise<QueueSnapshot> {
	const pool = getDrizzlePool()
	const { rows } = await pool.query<{
		ai_status: string
		n: number
	}>(`SELECT ai_status, count(*)::int AS n
       FROM messages
      WHERE deleted_at IS NULL
      GROUP BY 1`)
	const byState = Object.fromEntries(rows.map((r) => [r.ai_status, r.n]))
	// Overdue retries. A sustained non-zero value means the LLM endpoint is
	// failing and the queue is filling up behind it.
	const { rows: overdue } = await pool.query<{
		n: number
	}>(`SELECT count(*)::int AS n
       FROM messages
      WHERE ai_status = 'retry_wait'
        AND ready_for_work_at <= (extract(epoch FROM now()) * 1000)::bigint
        AND deleted_at IS NULL`)
	return {
		byState,
		retryOverdue: overdue[0]?.n ?? 0,
		dead: byState.dead ?? 0,
	}
}

async function emitQueueGauges(logger: Logger): Promise<void> {
	try {
		const { byState, retryOverdue } = await readQueueSnapshot()
		// Backlog is work that exists and is not yet finished. `claimed` counts:
		// those rows are being actively worked, not lost.
		setGauge(
			"moderation_queue_backlog",
			(byState.pending ?? 0) + (byState.claimed ?? 0),
		)
		setGauge("moderation_queue_pending", byState.pending ?? 0)
		setGauge("moderation_queue_claimed", byState.claimed ?? 0)
		setGauge("moderation_queue_retry_wait", byState.retry_wait ?? 0)
		setGauge("moderation_queue_analyzed", byState.analyzed ?? 0)
		// Terminal, like `analyzed`: deliberately never analysed (a channel on the
		// skip list). Not backlog — a gauge that showed it as work owed would
		// never drain for a channel that is exempt by design.
		setGauge("moderation_queue_skipped", byState.skipped ?? 0)
		// `dead` is the actionable number: messages the worker automatically retries after cooldown.
		setGauge("moderation_queue_dead", byState.dead ?? 0)
		setGauge("moderation_queue_retry_overdue", retryOverdue)
	} catch (err) {
		// A metrics scrape must never take the process down — and must not log on
		// every scrape either, since this runs on the Prometheus interval.
		logger.debug({ err }, "moderation queue metrics unavailable")
	}
}

// Queue status stream

/**
 * How often the dashboard is told what the queue looks like.
 *
 * 10s: the ribbon exists to make a silently dead pipeline legible in peripheral
 * vision, and a fault that takes minutes to show up is the failure mode it was
 * built for. Faster would be three extra counts per 10s per open socket for no
 * visible gain.
 */
const QUEUE_STATUS_INTERVAL_MS = 10_000

let queueStatusTimer: ReturnType<typeof setInterval> | null = null
let queueStatusInFlight: Promise<void> | undefined

/**
 * Turn a snapshot into the frame the browser parses.
 *
 * The field names are the ones `IAnalysisQueueStatus` in the frontend already
 * declares (`queuedConversations`, `activeRequests`, …) because the ribbon
 * predates this publisher and was reading a frame nobody ever sent. The
 * meaning of each is documented on `AnalysisQueueStatus`; the two lanes and the
 * circuit breaker it once reported no longer exist, so those fields are
 * constant and the honest signals moved into `lastError` / `retryOverdue` /
 * `dead`.
 */
export function toQueueStatus(snapshot: QueueSnapshot): AnalysisQueueStatus {
	const pending = snapshot.byState.pending ?? 0
	const claimed = snapshot.byState.claimed ?? 0
	const lastError =
		snapshot.retryOverdue > 0
			? `${snapshot.retryOverdue} retry(ies) overdue — the model endpoint is failing and the queue is filling behind it.`
			: snapshot.dead > 0
				? `${snapshot.dead} message(s) exhausted their attempts and await automatic recovery.`
				: null
	return {
		queuedConversations: pending,
		activeRequests: claimed,
		activeIndividualRequests: 0,
		individualInFlightCount: 0,
		individualCircuitBreakerActive: false,
		lastError,
		activeTextRequests: claimed,
		activeMediaRequests: 0,
		retryOverdue: snapshot.retryOverdue,
		dead: snapshot.dead,
	}
}

/**
 * Publish the queue to the dashboard, forever, every 10s.
 *
 * Without this the ribbon and the pulse in the top bar never left their
 * "unknown" state: the browser subscribed to `analysis_queue_status`, the event
 * had a channel, a broadcaster method and a type — and nothing in the process
 * ever published one. A monitor that is permanently grey is worse than no
 * monitor, because it looks like a healthy-but-quiet pipeline.
 *
 * Failures are logged at debug and the loop continues: a database blip must not
 * stop the stream, and the next tick is 10s away.
 */
export function startQueueStatusPublisher(
	broadcaster: EventBroadcaster,
	logger: Logger,
	intervalMs = QUEUE_STATUS_INTERVAL_MS,
): () => Promise<void> {
	if (queueStatusTimer) return async () => {}
	const tick = async (): Promise<void> => {
		try {
			const snapshot = await readQueueSnapshot()
			await broadcaster.analysisQueueStatus(
				toQueueStatus(snapshot) as unknown as Record<string, unknown>,
			)
		} catch (err) {
			logger.debug({ err }, "queue status publish failed")
		}
	}
	tick()
	queueStatusTimer = setInterval(() => {
		if (queueStatusInFlight) return
		queueStatusInFlight = tick().finally(() => {
			queueStatusInFlight = undefined
		})
	}, intervalMs)
	queueStatusTimer.unref?.()
	return async () => {
		if (queueStatusTimer) clearInterval(queueStatusTimer)
		queueStatusTimer = null
		await queueStatusInFlight
		queueStatusInFlight = undefined
	}
}
