// ---------------------------------------------------------------------------
// Redis Channel Constants — single source of truth
//
// Every Redis channel name used on the Redis bus. Capture and the dashboard run
// in ONE process now, but the bus and these channel names are unchanged:
// publishing still goes out over Redis and the bridge still reads it, so a
// failure inside one module cannot drop events for the other, and the wire
// format the frontend already parses is untouched.
//
// ONLY CHANNELS WITH BOTH A PUBLISHER AND A BROWSER SUBSCRIBER LIVE HERE. The
// bus used to declare eleven more (reactions, threads, presence, channel
// topics, guild members, attachments) that had no subscriber in the SPA at all
// — see the note in `core/events/eventTypes.ts`. A channel nobody reads is a
// standing invitation to believe the feature exists.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Event channels (capture -> dashboard, via pub/sub)
// ---------------------------------------------------------------------------

export const DISCORD_MESSAGE_CREATED = "discord:message:created"
export const DISCORD_MESSAGE_UPDATED = "discord:message:updated"
export const DISCORD_MESSAGE_DELETED = "discord:message:deleted"
export const DISCORD_MESSAGE_ANALYZED = "discord:message:analyzed"
export const DISCORD_ANALYSIS_QUEUE_STATUS = "discord:analysis:queue_status"
export const DISCORD_MODERATION_ACTION = "discord:moderation:action"

// ---------------------------------------------------------------------------
// Event envelope — used by capture when publishing to Redis
// ---------------------------------------------------------------------------

export interface DiscordGatewayEvent {
	type: string
	data: unknown
	timestamp: number
	source: string
}

// ---------------------------------------------------------------------------
// Discord Redis channel → WebSocket event type mapping (single source of truth)
// ---------------------------------------------------------------------------

/**
 * Maps each Discord Redis channel to its corresponding WebSocket event type.
 * Used by the backend Redis bridge to dispatch events to frontend WS clients.
 *
 * These strings are the browser's `TWsEventType` (`libs/ws/types.ts`) — the
 * two lists must name the same events, and a test asserts it.
 */
export const DISCORD_CHANNEL_TO_WS_EVENT: Record<string, string> = {
	[DISCORD_MESSAGE_CREATED]: "message_created",
	[DISCORD_MESSAGE_UPDATED]: "message_updated",
	[DISCORD_MESSAGE_DELETED]: "message_deleted",
	[DISCORD_MESSAGE_ANALYZED]: "message_analyzed",
	[DISCORD_ANALYSIS_QUEUE_STATUS]: "analysis_queue_status",
	[DISCORD_MODERATION_ACTION]: "moderation_action",
}
