/**
 * Unified configuration schema shared by all services.
 *
 * This is the single source of truth for all environment variables.
 * Individual services re-export from here; they do NOT define their own schemas.
 */

import { z } from "zod"
import { ConfigError } from "../errors/index.js"

export const configSchema = z
	.object({
		// ── Discord ──────────────────────────────────────────────────────────
		DISCORD_TOKEN: z
			.string()
			.min(1, "DISCORD_TOKEN is required")
			.transform((value) => value.replace(/^("|')|(?:("|'))$/g, "")),
		MONITOR_GUILD_IDS: z
			.string()
			.default("")
			.transform((v) => v.split(",").filter(Boolean)),
		MONITOR_GUILD_ID: z.string().min(1).optional(),
		TEXT_GUILD_ID: z.string().min(1).optional(),
		TEXT_CHANNEL_ID: z.string().min(1).optional(),
		EXCLUDED_CHANNEL_IDS: z
			.string()
			.default("")
			.transform((v) => v.split(",").filter(Boolean))
			.describe(
				"Channel IDs to exclude from capture AND from every read — a channel listed here disappears from the dashboard, including rows captured before it was listed",
			),
		EXCLUDED_THREAD_IDS: z
			.string()
			.default("")
			.transform((v) => v.split(",").filter(Boolean))
			.describe(
				"Thread IDs to exclude from capture and from every read, same as EXCLUDED_CHANNEL_IDS",
			),
		BOT_EXCLUDED_CHANNEL_IDS: z
			.string()
			.default("1206269771340058694,1318544753821880362")
			.transform((v) => v.split(",").filter(Boolean))
			.describe(
				"Channel IDs where bot messages are NOT captured/analyzed (bot detection stays on everywhere else)",
			),
		// User IDs whose messages are captured but NEVER AI-analyzed (skip result
		// directly, like age-restricted). Used for high-volume music/reaction
		// bots that spam the chat log (e.g. Jockie Music) — their now-playing
		// embeds carry no moderation signal.
		AI_SKIP_ANALYSIS_USER_IDS: z
			.string()
			.default("411916947773587456")
			.transform((v) => v.split(",").filter(Boolean))
			.describe("User IDs to skip AI analysis for (captured but not analyzed)"),
		// Channel IDs whose messages are never AI-analyzed. Unlike
		// EXCLUDED_CHANNEL_IDS these are still CAPTURED and still shown on the
		// dashboard — only the judgement is withheld, and the message lands in the
		// terminal `skipped` state so it is never re-claimed.
		//
		// This is for channels that are deliberately outside moderation: a
		// bot-dedicated channel, where the traffic is command output rather than
		// conversation. Use EXCLUDED_CHANNEL_IDS instead when the channel should
		// be invisible to the dashboard too.
		//
		// A thread inherits its parent's id, so listing a channel also exempts
		// every thread under it (messages.channel_id stores the parent).
		//
		// Entries are trimmed because this list is hand-edited as a CI secret
		// (`a, b` is the natural way to write it) and an untrimmed id would match
		// nothing — the channel would stay moderated with no error anywhere.
		AI_SKIP_ANALYSIS_CHANNEL_IDS: z
			.string()
			.default("")
			.transform((v) =>
				v
					.split(",")
					.map((id) => id.trim())
					.filter(Boolean),
			)
			.describe(
				"Channel IDs to skip AI analysis for (captured, never analyzed)",
			),

		// Thread IDs exempt from AI analysis, with the same terminal `skipped`
		// treatment as the channel list above.
		//
		// This list exists because the channel list CANNOT express it:
		// `messages.channel_id` stores the PARENT for a thread
		// (getMessageLocation writes parentId), so a thread id added to
		// AI_SKIP_ANALYSIS_CHANNEL_IDS matches nothing and the thread stays
		// moderated with no error anywhere. `messages.thread_id` carries the
		// thread's own id, and the worker matches on that here.
		//
		// Trimmed for the same reason as the list above: hand-edited CI secret.
		AI_SKIP_ANALYSIS_THREAD_IDS: z
			.string()
			.default("")
			.transform((v) =>
				v
					.split(",")
					.map((id) => id.trim())
					.filter(Boolean),
			)
			.describe(
				"Thread IDs to skip AI analysis for (captured, never analyzed)",
			),

		// ── Server ───────────────────────────────────────────────────────────
		NODE_ENV: z
			.enum(["development", "production", "test"])
			.default("development"),
		// The logger reads LOG_LEVEL straight from process.env so that it cannot
		// depend on this module loading successfully — but the dashboard's config
		// endpoint reports it, so the schema declares it too or Zod strips it and
		// the dashboard always shows "info".
		LOG_LEVEL: z
			.enum(["error", "warn", "info", "http", "verbose", "debug", "silly"])
			.default("info"),
		// The HTTP/WS surface the dashboard and oRPC clients connect to.
		//
		// Port 4001 is what Caddy proxies and what the deploy health check
		// probes.
		//
		// The HOST is load-bearing, not cosmetic. `serve()` with no hostname
		// binds 0.0.0.0, so the backend was reachable directly on the public IP
		// (45.127.35.244:4001) — straight past Caddy and nginx, with no TLS and
		// no access log. Nothing in the proxy chain protected it; the proxies
		// were bypassed, not defended-through. Loopback-only makes the proxy the
		// only way in, which is what the rest of this config assumed all along.
		//
		// Overridable because CI's health check and any future container run may
		// need a different bind, but the DEFAULT is the safe one — a public bind
		// has to be chosen deliberately.
		// 4001, the port every deployed environment actually uses: the Caddy
		// upstream, the systemd unit's health check and the Vite dev proxy all
		// point here. The schema default used to be 3001, so a run with no env
		// listened somewhere nothing was looking and the dashboard showed a
		// backend that was not there.
		WEBSERVER_PORT: z.coerce.number().positive().default(4001),
		WEBSERVER_HOST: z.string().default("127.0.0.1"),

		// ── Write authorization ──────────────────────────────────────────────
		// The dashboard is intentionally PUBLIC (see the note in http/app.ts):
		// every read procedure is unauthenticated because there is no user model.
		// That is defensible for reads and indefensible for writes — an
		// unauthenticated `POST /trpc/uiState.update` lets anyone reaching the
		// port write arbitrary keys into the database.
		//
		// What bounds the exposure is the LOOPBACK BIND above, not a proxy: an
		// older comment here claimed "nginx restricts the surface", which was
		// never true. nginx sat in front on :4009 while the backend listened on
		// 0.0.0.0:4001, so anyone who knew the port skipped it entirely. Both
		// are gone now — Caddy is the only door, and it only reaches loopback.
		// The token below is the second layer, not the first.
		//
		// So writes are gated on a shared secret rather than a user model, which is
		// the smallest change that actually closes the hole. Empty means "no writes
		// are accepted"; it does NOT mean "allow writes without a token".
		//
		// Required in production and enforced in loadConfig() below — an empty
		// token in production would silently re-open what this closes.
		//
		// NOT exposed by the config.get procedure, which enumerates keys
		// explicitly; keep it that way if that handler is ever widened to a spread.
		MUTATION_TOKEN: z.string().default(""),

		WEBHOOK_URLS: z
			.string()
			.default("")
			.transform((v) => v.split(",").filter(Boolean)),

		// ── Database (PostgreSQL) ────────────────────────────────────────────
		DATABASE_URL: z.string().optional(),
		POSTGRES_HOST: z.string().default("localhost"),
		POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
		POSTGRES_USER: z.string().optional(),
		POSTGRES_PASSWORD: z.string().optional(),
		POSTGRES_DB: z.string().optional(),
		// Idle-pool floor. Kept at 0 so the long-lived gateway processes (the
		// selfbot and the moderation worker, each owning its own pg Pool) do not
		// hold ~10 permanently open idle connections to PgBouncer. The pool still
		// grows on demand up to POSTGRES_POOL_MAX; min:0 only drops idle clients
		// after idleTimeoutMillis. This both trims RSS and frees PgBouncer slots.
		POSTGRES_POOL_MIN: z.coerce.number().int().min(0).default(0),
		// Ceiling for the gateway's per-process pg Pool. Each process owns its own
		// pool (the selfbot and the moderation worker), so this value is the
		// per-process cap. Kept at 10 (2026-09-09 audit): the real
		// bottleneck is PgBouncer's per-(user,db) default_pool_size on imrnes —
		// raising this ceiling without raising the Bouncer pool just makes more
		// clients queue at the same 20 slots. pool_mode=session means each pg
		// Pool client occupies a Bouncer slot for the whole transaction; min:0
		// + idleTimeoutMillis frees idle slots automatically.
		POSTGRES_POOL_MAX: z.coerce.number().int().positive().default(10),

		// ── Redis ────────────────────────────────────────────────────────────
		REDIS_URL: z.string().default("redis://localhost:6379"),

		// ── Backlog sync ────────────────────────────────────────────────────
		BACKLOG_SYNC_HOURS: z.coerce.number().positive().default(24),
		BACKLOG_SYNC_BATCH_SIZE: z.coerce
			.number()
			.int()
			.positive()
			.max(100)
			.default(100),

		// ── Attachments ─────────────────────────────────────────────────────
		TELE_UPLOAD_URL: z
			.string()
			.url()
			.default("https://upload.asepharyana.my.id/api/upload"),
		ATTACHMENT_UPLOAD_TIMEOUT_MS: z.coerce.number().positive().default(30000),
		ATTACHMENT_MAX_SIZE_MB: z.coerce.number().positive().default(100),
		ATTACHMENT_RETRY_ATTEMPTS: z.coerce.number().positive().default(3),

		// ── AI Analysis ─────────────────────────────────────────────────────
		AI_LLM_API_KEY: z.string().optional(),
		// 9router — the OpenAI-compatible router on this host (127.0.0.1:4014).
		// Loopback on purpose: the gateway runs on the same machine as 9router,
		// so no TLS/proxy hop is needed (and localhost bypasses 9router's
		// remote-key guard). Public alias https://9router.asepharyana.my.id/v1
		// works too but requires the key for every call.
		AI_LLM_BASE_URL: z.string().url().default("http://127.0.0.1:4014/v1"),
		AI_LLM_MODEL: z.string().default("text"),
		// ── Vision (multimodal) pass ─────────────────────────────────────────
		//
		// The vision pass sends REAL image content blocks, so it needs its own
		// model alias, and optionally its own credentials/endpoint. These three
		// used to exist in the deployment env but were absent from this schema —
		// Zod strips unknown keys, so they were silently dropped and the vision
		// call fell back to the text model with the URL as a *string*, which the
		// model answers with "Tidak dapat memproses URL gambar". Every image
		// message therefore reached moderation with zero visual evidence.
		AI_LLM_VISION_MODEL: z.string().default("text"),
		AI_LLM_VISION_BASE_URL: z.string().url().optional(),
		AI_LLM_VISION_API_KEY: z.string().optional(),
		AI_LLM_DISABLE_THINKING: z
			.string()
			.default("true")
			.transform((v) => v === "true")
			.describe(
				"Disable LLM chain-of-thought (reasoning/thinking) to speed up AI analysis. Set false to restore thinking.",
			),
		AI_LLM_MEDIA_MAX_CONCURRENT: z.coerce.number().int().positive().default(4),
		AI_LLM_MAX_COMPLETION_TOKENS: z.coerce
			.number()
			.int()
			.positive()
			.default(16384),
		// Standalone image/sticker/emoji vision analysis (analyzeSingleMediaImage
		// → llmVision → llmChat). Decoupled from the media *batch* timeout above so
		// a single vision call can be tuned independently. 2 minutes by default —
		// vision models (especially behind a router) need headroom for large images
		// and the media batch budget grew to 120s (2026-09-09) so single-image calls
		// must not be the bottleneck in the fallback chain.
		AI_LLM_VISION_ANALYSIS_TIMEOUT_MS: z.coerce
			.number()
			.int()
			.positive()
			.default(120_000),

		// ── AI Analysis Timing ──────────────────────────────────────────────
		// ── Moderation worker ──────────────────────────────────────────────
		//
		// The scheduler, the text/media lanes, the per-conversation locks, the
		// cooldown maps and the circuit breaker are all gone. What is left is a
		// claim loop, and these are the only knobs it has. Each one exists because
		// the worker reads it — there is no configuration for a subsystem that
		// no longer exists.
		//
		// Messages claimed per LLM call. Larger batches are cheaper per message
		// but risk a timeout that loses the whole batch's work.
		AI_ANALYSIS_MAX_BATCH_SIZE: z.coerce.number().int().positive().default(25),
		// How long a claim is held. The worker asserts at construction that this
		// covers the WHOLE batch: the vision pre-pass plus the moderation call.
		//
		// The pre-pass runs at AI_LLM_MEDIA_MAX_CONCURRENT wide, so a fully-media
		// batch pays visionTimeoutMs once PER WAVE, not once — the check below
		// multiplies out ceil(batch / concurrency). Checking only one call was a
		// 4.3x understatement at the old defaults (10 waves x 120s + 90s = 1290s
		// under a 300s lease), which is the same duplicate-work failure the
		// assertion exists to prevent, reintroduced through a smaller arithmetic
		// mistake.
		AI_ANALYSIS_PROCESSING_TIMEOUT_MS: z.coerce
			.number()
			.int()
			.positive()
			.default(1500000),
		// Deadline for one LLM call.
		AI_ANALYSIS_LLM_TIMEOUT_MS: z.coerce
			.number()
			.int()
			.positive()
			.default(90000),
		// Poll interval when the queue is empty.
		AI_ANALYSIS_POLL_INTERVAL_MS: z.coerce
			.number()
			.int()
			.positive()
			.default(2000),
		// Attempts before a message is parked in 'dead' for a human. This is the
		// only bound on LLM spend per message, and it replaces the old
		// per-lane retry + parse-repair + individual-fallback cascade.
		AI_ANALYSIS_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
		// Base of the exponential backoff; attempt N waits base * 2^(N-1).
		AI_ANALYSIS_RETRY_BACKOFF_MS: z.coerce
			.number()
			.int()
			.positive()
			.default(15000),

		// ── Prompt context ──────────────────────────────────────────────────
		// How many PRECEDING messages are put in the prompt per analysed message.
		// `WorkerConfig` carried a `contextWindow` that nothing read, so the feature
		// was off in production while the config claimed 10 — this env is what
		// makes it real and tunable. 0 is valid (feature off), hence not
		// `.positive()`. Capped at 50: each row is a whole message of prompt, and
		// past roughly that the context costs more than it informs.
		AI_MODERATION_CONTEXT_WINDOW: z.coerce
			.number()
			.int()
			.min(0)
			.max(50)
			.default(10),

		// ── Auto Delete ─────────────────────────────────────────────────────
		AUTO_DELETE_FLAGGED_DELAY_MS: z.coerce.number().min(0).default(0),
		AUTO_DELETE_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.5),
		AUTO_DELETE_ALLOWED_CATEGORIES: z.string().default(""),
		AUTO_DELETE_EXCLUDED_CHANNEL_IDS: z.string().default(""),
		AUTO_DELETE_EXCLUDED_USER_IDS: z.string().default(""),
		// Role ids whose holders are exempt from automatic enforcement.
		//
		// The default is populated, not empty, and that is deliberate: a new env
		// var ships INERT until the same key exists in the secret store (the
		// deploy builds and restarts; it never creates a variable), so a default
		// of "" would ship an exemption that silently does nothing. These three
		// are the server's admin roles — the account cannot change their
		// nicknames at all (Discord answers 50013 for any role above it), so
		// every attempt was a doomed PATCH recorded as a failed audit row.
		AUTO_DELETE_EXEMPT_ROLE_IDS: z
			.string()
			.default("1504423881849442354,1265133714829086801,1206223343905148959"),
		AUTO_DELETE_LOG_CHANNEL_ID: z.string().default(""),

		// ── Nickname Reset (offensive_username enforcement) ────────────────
		// When the only violation is the member's server nickname, reset the
		// nickname to the default username instead of deleting the message.
		AUTO_NICKNAME_RESET_COOLDOWN_MS: z.coerce
			.number()
			.positive()
			.default(10 * 60 * 1000),

		// ── Retention ───────────────────────────────────────────────────────
		RETENTION_MESSAGES_DAYS: z.coerce.number().int().min(0).default(0),
		RETENTION_ATTACHMENTS_DAYS: z.coerce.number().int().min(0).default(0),
		RETENTION_CLEANUP_INTERVAL_MS: z.coerce
			.number()
			.positive()
			.default(24 * 60 * 60 * 1000),

		// ── Hindsight memory bank ───────────────────────────────────────────
		//
		// A zero-LLM bank: `retain_extraction_mode: "chunks"` and
		// `enable_observations: false` mean the only model calls are the
		// self-hosted embedding endpoint and the local ONNX reranker. Nothing
		// here may ever call a chat model — moderation already pays for one
		// per message, and a second per verdict would double the bill for no
		// extra signal.
		//
		// Default is the loopback address on the SAME host as the backend, so
		// the integration needs no TLS hop, no auth and no open port. Writing
		// and reading are separately gated: the writer can be on while recall
		// is off, which is the state between the backfill and the first reader.
		HINDSIGHT_URL: z.string().url().default("http://127.0.0.1:8890"),
		HINDSIGHT_BANK: z.string().min(1).default("gmw"),
		HINDSIGHT_WRITE: z
			.string()
			.default("false")
			.transform((v) => v === "true"),
		HINDSIGHT_RECALL: z
			.string()
			.default("false")
			.transform((v) => v === "true"),
		// Recall is a per-request cost on a path a member is waiting on, so the
		// deadline is bounded — but it must clear the MEASURED latency or every
		// call fails open and the feature is silently dead. Measured on the
		// live bank (1453 documents, reranked, loopback): 1.4-3.6s warm, 9.4s
		// on the first call after an idle period while the ONNX reranker
		// reloads. The earlier 2000ms was below the warm path and made every
		// recall time out while `memory.status` still reported healthy.
		HINDSIGHT_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
		// Reranker floor. CALIBRATED against this bank's own document shape
		// (one sentence + field list), 12 probes, top-1 of each:
		//
		//   unrelated ("resep rendang", "harga bitcoin", "cara instal nginx")
		//     0.000 - 0.010
		//   paraphrase of the right precedent
		//     0.021 - 0.628
		//   near-exact match
		//     0.847 - 0.996
		//
		// 0.05 sits 5x above every junk score measured and admits the whole
		// paraphrase band except its far tail (0.021, "bagi link bacaan teknis"
		// for a message about sharing a tech article). That tail is a real
		// miss and is accepted: a floor low enough to catch it is 2x above the
		// junk ceiling, which is inside the noise of a 12-sample calibration.
		// Recall ranks correctly at EVERY score above, so the floor is an
		// abstain gate, not a ranking threshold.
		HINDSIGHT_MIN_RERANK: z.coerce.number().min(0).max(1).default(0.05),
		// How often the writer drains new verdicts into the bank.
		HINDSIGHT_WRITE_INTERVAL_MS: z.coerce
			.number()
			.int()
			.positive()
			.default(60_000),
		// Prune ceiling for the bank. Deleting a verdict from Postgres does not
		// delete its memory, so without a cap the bank grows forever.
		HINDSIGHT_MAX_DOCUMENTS: z.coerce.number().int().positive().default(50000),
		// Filesystem the bank's Postgres writes to, used by the backfill's
		// disk guard. A path, not a device: the guard calls `statfs` on it.
		HINDSIGHT_DISK_PATH: z.string().default("/"),
	})
	.superRefine((value, ctx) => {
		if (!value.AI_LLM_API_KEY) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["AI_LLM_API_KEY"],
				message: "AI_LLM_API_KEY is required",
			})
		}

		// A claim lease shorter than the worst-case batch time means a slow call
		// outlives its own claim: the sweeper hands the messages to a second
		// worker while the first is still paying for them. That reintroduces
		// exactly the duplicate-verdict class this design exists to make
		// impossible, so it is rejected at boot rather than discovered in
		// production.
		//
		// The worst case covers the WHOLE batch: the vision pre-pass, which runs
		// once per WAVE because it is capped at AI_LLM_MEDIA_MAX_CONCURRENT in
		// flight, and then the single moderation call.
		{
			const waves = Math.ceil(
				value.AI_ANALYSIS_MAX_BATCH_SIZE /
					Math.max(1, value.AI_LLM_MEDIA_MAX_CONCURRENT),
			)
			const worstCase =
				waves * value.AI_LLM_VISION_ANALYSIS_TIMEOUT_MS +
				value.AI_ANALYSIS_LLM_TIMEOUT_MS
			if (value.AI_ANALYSIS_PROCESSING_TIMEOUT_MS <= worstCase) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ["AI_ANALYSIS_PROCESSING_TIMEOUT_MS"],
					message:
						"AI_ANALYSIS_PROCESSING_TIMEOUT_MS (the claim lease) must be greater than the " +
						"worst-case batch time: " +
						`ceil(${value.AI_ANALYSIS_MAX_BATCH_SIZE} / ${value.AI_LLM_MEDIA_MAX_CONCURRENT}) ` +
						`vision waves x ${value.AI_LLM_VISION_ANALYSIS_TIMEOUT_MS}ms + ` +
						`${value.AI_ANALYSIS_LLM_TIMEOUT_MS}ms = ${worstCase}ms, ` +
						"otherwise a media batch is reclaimed and reprocessed while still in flight",
				})
			}
		}

		// Validate database configuration
		if (!value.DATABASE_URL && !value.POSTGRES_HOST) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ["DATABASE_URL"],
				message: "Either DATABASE_URL or POSTGRES_HOST must be provided",
			})
		}
	})

export type AppConfig = z.infer<typeof configSchema> & {
	EFFECTIVE_TEXT_GUILD_ID?: string
	EFFECTIVE_MONITOR_GUILD_IDS: string[]
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
	try {
		const parsed = configSchema.parse(env)

		// MUTATION_TOKEN gates privileged write procedures. Failing closed in
		// production is deliberate: an operator who forgets to set it should get a
		// refusal to boot, not a silently public shared-state write endpoint.
		// Development and test keep the empty default so `pnpm dev` and the
		// hermetic unit suite work unchanged.
		//
		// Checked here rather than in the middleware so the failure names the
		// missing variable instead of surfacing as a 403 nobody can explain.
		if (
			parsed.NODE_ENV === "production" &&
			parsed.MUTATION_TOKEN.trim().length < 16
		) {
			throw new ConfigError(
				"MUTATION_TOKEN is required in production and must be at least 16 characters.\n" +
					"Privileged writes (currently uiState.update) are unauthenticated without it.\n" +
					"Generate one with: openssl rand -hex 32",
			)
		}

		return {
			...parsed,
			EFFECTIVE_TEXT_GUILD_ID: parsed.TEXT_GUILD_ID ?? parsed.MONITOR_GUILD_ID,
			EFFECTIVE_MONITOR_GUILD_IDS:
				parsed.MONITOR_GUILD_IDS.length > 0
					? parsed.MONITOR_GUILD_IDS
					: parsed.MONITOR_GUILD_ID
						? [parsed.MONITOR_GUILD_ID]
						: [],
		}
	} catch (error) {
		if (error instanceof z.ZodError) {
			const messages = error.issues
				.map((e) => `${e.path.join(".")}: ${e.message}`)
				.join("\n")
			throw new ConfigError(`Configuration validation failed:\n${messages}`)
		}
		throw error
	}
}

/** Singleton config loaded from process.env at import time. */
export const config = loadConfig()
