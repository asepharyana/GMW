/**
 * Event types broadcast on the `/ws` socket.
 *
 * EXACTLY THE EVENTS THE BACKEND PUBLISHES AND SOMETHING HERE SUBSCRIBES TO.
 * The backend's `DISCORD_CHANNEL_TO_WS_EVENT` is the other half of this list,
 * and `apps/frontend/src/libs/ws/events.test.ts` asserts the two agree — so an
 * event cannot be declared here that nothing sends, nor sent that nothing
 * declares.
 *
 * What used to be here and why it is gone: `reaction_*`, `thread_*`,
 * `presence_updated`, `channel_topic_updated`, `guild_member_*` and
 * `attachment_*` had no subscriber in the SPA; `message_snapshot` /
 * `message_snapshot_end` were a replay protocol with a working backend and no
 * caller; `ui_state` / `user_state` were one-shot frames sent on connect that
 * nothing read. Each one made the wire look richer than the product is.
 *
 * `heartbeat` stays: the backend sends it every 30s and the client ignores it,
 * which is the correct handling for a keepalive.
 *
 * The payload is the gateway event's `data` field, already unwrapped from the
 * `{type, data, timestamp, source}` envelope by the backend.
 */
export type TWsEventType =
	| "message_created"
	| "message_updated"
	| "message_deleted"
	| "message_analyzed"
	| "analysis_queue_status"
	| "moderation_action"
	| "heartbeat"

export interface IWsEvent<T = unknown> {
	type: TWsEventType
	data: T
	timestamp: string
}

/**
 * The queue as the backend reports it every 10s
 * (`startQueueStatusPublisher` in `plugins/monitor.ts`).
 *
 * Every field is a count over the queue in Postgres. The lane and circuit
 * breaker fields predate the current worker and are constant now — they stay
 * because the ribbon reads them, and the comments here say what they mean.
 */
export interface IAnalysisQueueStatus {
	/** Messages waiting to be claimed (`ai_status = 'pending'`). */
	queuedConversations: number
	/** Messages a worker holds right now (`ai_status = 'claimed'`). */
	activeRequests: number
	/** Always 0 — the individual lane no longer exists. */
	activeIndividualRequests: number
	/** Always 0, for the same reason. */
	individualInFlightCount: number
	/** Always false. A failing provider surfaces as `lastError`. */
	individualCircuitBreakerActive: boolean
	/** Why the pipeline is stalled, or null. Derived from queue evidence only. */
	lastError: string | null
	/** Same as `activeRequests`. */
	activeTextRequests?: number
	/** Always 0 — the media lane has no worker of its own. */
	activeMediaRequests?: number
	/** Retries whose `ready_for_work_at` has passed. */
	retryOverdue?: number
	/** Messages that exhausted their attempts and await automatic recovery. */
	dead?: number
}

export type TConnectionStatus =
	| "connecting"
	| "connected"
	| "reconnecting"
	| "error"
