// Shared moderation types for all services
// Source of truth — snake_case + number (matching PostgreSQL schema)

/**
 * The QUEUE state, not the judgement.
 *
 * Migration 0020 replaced the v1 set with a hard CHECK constraint:
 *   CHECK (ai_status IN ('pending','claimed','analyzed','retry_wait','dead','skipped'))
 * so the v1 values ("processing", "clean", "warn", "flagged", "error") are
 * rejected by the database. Declaring them here let code type-check against a
 * state that can never be written. The judgement is `verdicts.status`
 * ("clean" | "warn" | "flagged" | "error"), a separate column entirely.
 */
export type AIStatus =
	| "pending"
	| "claimed"
	| "analyzed"
	| "retry_wait"
	| "dead"
	| "skipped"

/**
 * The verdict, from the `verdicts` table. Never stored in `ai_status`.
 *
 * Two real answers and one non-answer: a message either violates the policy
 * (`deleted`) or it does not (`clean`). There is no `warn`/`flagged` middle
 * tier, because a middle tier in practice meant "nobody acted on this" — the
 * message stayed up while the pipeline called it handled. `error` is not a
 * middle tier; it means the model could not read the message at all, which is a
 * different thing entirely and still never authorises a deletion.
 */
export type VerdictStatus = "clean" | "deleted" | "error"

/**
 * `analysis_attempts.outcome` — one row per model call, successful or not.
 *
 * This vocabulary is a STORAGE fact, not a preference: `0000_baseline.sql`
 * pins it with a CHECK constraint
 *   CHECK (outcome = ANY (ARRAY['success','llm_error','parse_error',
 *                              'abandoned','duplicate']))
 * so any other value is rejected by the database at write time.
 *
 * It lives in shared contracts because two consumers derive the same public
 * "auto-moderation coverage" number from it — `ModerationRepository.getCoverage`
 * and the weekly digest scheduler. When each one spelled the value list out
 * itself, they drifted: the repository was corrected to read
 * `analysis_attempts` while the digest kept reading `ai_analysis_runs`, a table
 * the rewrite left with no writer, so the digest reported a permanent 0%.
 */
export type AnalysisAttemptOutcome =
	| "success"
	| "llm_error"
	| "parse_error"
	| "abandoned"
	| "duplicate"

/**
 * Outcomes that DID produce a usable verdict.
 *
 * `duplicate` belongs here and is not a failure: the model answered fine, the
 * result was merely discarded because a newer attempt for the same message had
 * already landed. Counting it as a failure understates coverage.
 */
const SUCCESSFUL_ATTEMPT_OUTCOMES: readonly AnalysisAttemptOutcome[] = [
	"success",
	"duplicate",
]

/**
 * The distinct outcomes the failing half of the CHECK constraint allows. Kept
 * as one list so a new failure mode added to the database is added in one
 * place, rather than in every caller that computes a rate.
 */
const FAILED_ATTEMPT_OUTCOMES: readonly AnalysisAttemptOutcome[] = [
	"llm_error",
	"parse_error",
	"abandoned",
]

/**
 * Turn a per-outcome count map into the coverage figures the dashboard and the
 * digest both publish.
 *
 * `coverage_rate` is the share of ATTEMPTS that produced a verdict, so it is
 * the honest "how much of this is automated" denominator: a message retried
 * three times and succeeding on the third counts as three attempts, one of
 * which completed — not as one success out of one.
 */
export function summarizeAttemptOutcomes(counts: Record<string, number>): {
	total: number
	completed: number
	failed: number
	outcomes: Record<string, number>
	coverage_rate: number
	failed_rate: number
} {
	let total = 0
	for (const n of Object.values(counts)) total += n

	const sum = (keys: readonly AnalysisAttemptOutcome[]) =>
		keys.reduce((acc, k) => acc + (counts[k] ?? 0), 0)

	const completed = sum(SUCCESSFUL_ATTEMPT_OUTCOMES)
	const failed = sum(FAILED_ATTEMPT_OUTCOMES)

	return {
		total,
		completed,
		failed,
		outcomes: counts,
		coverage_rate:
			total > 0 ? Number(((completed / total) * 100).toFixed(1)) : 0,
		failed_rate: total > 0 ? Number(((failed / total) * 100).toFixed(1)) : 0,
	}
}

/**
 * The slice of the event bus capture depends on.
 *
 * A structural interface, not `EventBroadcaster` itself, so a capture test can
 * pass a two-line stub. It lists exactly the events the dashboard renders —
 * adding a method here without a subscriber is how the bus accumulated eleven
 * events nobody read.
 */
export interface BroadcasterClient {
	messageCreated: (data: unknown) => void
	messageUpdated: (data: unknown) => void
	messageDeleted: (data: unknown) => void
	messageAnalyzed: (data: unknown) => void
	moderationAction: (data: unknown) => void
	analysisQueueStatus: (data: unknown) => void
}

export type ModerationBroadcaster = BroadcasterClient

export interface RoleMetadata {
	id: string
	name: string
	position: number
}

export interface UserMetadata {
	userId: string
	username: string
	tag: string
	displayName: string
	avatarUrl: string
	bot: boolean
	roles: RoleMetadata[]
	highestRole: RoleMetadata | null
	joinedTimestamp: number | null
}

export interface MessageRecord {
	id: string
	guild_id: string
	channel_id: string
	thread_id: string | null
	user_id: string
	username: string
	avatar_url: string | null
	content: string
	edited_content: string | null
	created_at: number
	edited_at: number | null
	deleted_at: number | null
	type: "text" | "edited" | "deleted"
	is_reply: boolean | null
	is_forward: boolean | null
	is_crosspost: boolean | null
	reference_message_id: string | null
	reference_channel_id: string | null
	reference_guild_id: string | null
	metadata: string | null
	ai_status?: AIStatus | null
	ai_moderation_flags?: string | null
	ai_moderation_score?: number | null
	ai_analysis?: string | null
	ai_categories?: string | null
	ai_confidence?: number | null
	ai_analyzed_at?: number | null
	ai_error?: string | null
	// ── The JUDGEMENT (from `verdicts`, joined by the backend) ───────────────
	//
	// `ai_status` is the QUEUE position and only ever says whether the worker
	// is finished; it never carries the outcome. Without these fields a
	// consumer of this record cannot tell "judged clean" from "not judged yet",
	// and the dashboard badge falls back to rendering "unjudged".
	verdict_status?: VerdictStatus | null
	/** Why the model deleted it. Required for a `deleted` verdict so the
	 *  decision is auditable and appealable. */
	verdict_reason?: string | null
	verdict_score?: number | null
	verdict_confidence?: number | null
	verdict_flags?: string[] | null
	verdict_categories?: string[] | null
	verdict_analysis?: string | null
	verdict_model?: string | null
	verdict_policy_version?: string | null
	/** Wall-clock LLM time for the judgement, in ms. Written on the verdict
	 *  row, not on `messages`. */
	ai_analysis_duration_ms?: number | null
}

export interface AttachmentRecord {
	id: string
	message_id: string
	guild_id: string
	channel_id: string
	thread_id: string | null
	user_id: string
	filename: string
	size: number
	type: string
	discord_url: string
	uploaded_url: string | null
	upload_status: "pending" | "uploaded" | "failed"
	upload_error: string | null
	created_at: number
	uploaded_at: number | null
}

export interface DashboardMessage {
	id: string
	channel_id: string
	user_id: string
	username: string
	avatar_url: string | null
	content: string
	created_at: number
	type: "text" | "image" | "voice"
}

export interface MessageQuery {
	guildId?: string
	channelId?: string
	threadId?: string
	status?: AIStatus[]
	userId?: string
	q?: string
	cursor?: string
	limit: number
}

export interface PageResult<T> {
	data: T[]
	nextCursor: string | null
}

export interface AnalysisResult {
	messageId: string
	status: Exclude<AIStatus, "pending">
	flags: string[]
	score: number
	analysis: string
	categories?: string[]
	confidence?: number
	policyVersion?: string
	evidence?: string[]
}

/**
 * The moderation queue as the dashboard's ribbon reads it.
 *
 * EVERY FIELD IS A COUNT OVER THE QUEUE ITSELF (Postgres), not a number held in
 * one process's memory. The pre-rewrite version answered from in-process
 * counters, so a restarted gateway reported an empty queue while thousands of
 * messages sat in `retry_wait`, and a second worker was invisible. The names
 * below predate the rewrite and are kept because the browser parses them; the
 * comments say what each one actually measures now.
 */
export interface AnalysisQueueStatus {
	/** Messages waiting for a worker to claim them (`ai_status = 'pending'`). */
	queuedConversations: number
	/** Messages a worker holds right now (`ai_status = 'claimed'`). */
	activeRequests: number
	/** Always 0. The individual lane this counted no longer exists. */
	activeIndividualRequests: number
	/** Always 0, for the same reason as above. */
	individualInFlightCount: number
	/** Always false. There is no circuit breaker; a failing provider shows up as `lastError`. */
	individualCircuitBreakerActive: boolean
	/**
	 * Why the pipeline is stalled, or null when it is not.
	 *
	 * Only ever set from evidence in the queue: retries that are overdue (the
	 * provider is failing and the backlog is filling behind it), or messages
	 * that ran out of attempts and now await automatic recovery. Never a guess.
	 */
	lastError: string | null
	/** Same as `activeRequests`; kept because the browser still reads it. */
	activeTextRequests?: number
	/** Always 0. The media lane no longer has its own worker. */
	activeMediaRequests?: number
	/** Retries whose `ready_for_work_at` has passed — a provider fault signal. */
	retryOverdue?: number
	/** Messages that exhausted their attempts and await automatic recovery. */
	dead?: number
}

export type ReviewStatus = "pending" | "approved" | "rejected" | "escalated"

export interface MessageReview {
	id: string
	message_id: string
	guild_id: string
	channel_id: string
	reviewer_id: string | null
	status: ReviewStatus
	notes: string | null
	created_at: number
	reviewed_at: number | null
}

export type ModerationActionType = "delete_message" | "reset_nickname"

export interface ModerationAction {
	id: string
	message_id: string | null
	user_id: string | null
	guild_id: string
	action_type: ModerationActionType
	reason: string | null
	username: string | null
	server_nick: string | null
	executed_by: string | null
	status: "pending" | "executed" | "failed"
	error: string | null
	created_at: number
	executed_at: number | null
}

export interface RetentionPolicy {
	id: string
	guild_id: string
	channel_id: string | null
	retention_days: number
	apply_to_media: boolean
	apply_to_voice: boolean
	enabled: boolean
	created_at: number
	updated_at: number
}
