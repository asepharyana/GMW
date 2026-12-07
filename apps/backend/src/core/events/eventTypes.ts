import {
	DISCORD_ANALYSIS_QUEUE_STATUS,
	DISCORD_MESSAGE_ANALYZED,
	DISCORD_MESSAGE_CREATED,
	DISCORD_MESSAGE_DELETED,
	DISCORD_MESSAGE_UPDATED,
	DISCORD_MODERATION_ACTION,
	type DiscordGatewayEvent,
} from "../contracts/redis-channels.js"

export type { DiscordGatewayEvent }

/**
 * The channels this process actually publishes.
 *
 * Every entry has a publisher AND a browser subscriber. The bus used to carry
 * sixteen more — reactions, threads, presence, channel topics, guild members,
 * attachments — each with a channel constant, a broadcaster method, a
 * `DISCORD_CHANNEL_TO_WS_EVENT` entry and a type on the frontend, and NOT ONE
 * of them had a subscriber in the SPA. They are gone rather than wired: an
 * event nobody renders is a claim about a feature that does not exist, and it
 * costs a Redis round trip, a WS frame and a listener set per open socket.
 *
 * Adding one back is a two-file change by design: the constant in
 * `contracts/redis-channels.ts`, and the browser's `TWsEventType` — which is
 * what keeps the two ends of the wire from drifting apart silently.
 */
export const EventChannels = {
	MESSAGE_CREATED: DISCORD_MESSAGE_CREATED,
	MESSAGE_UPDATED: DISCORD_MESSAGE_UPDATED,
	MESSAGE_DELETED: DISCORD_MESSAGE_DELETED,
	MESSAGE_ANALYZED: DISCORD_MESSAGE_ANALYZED,
	ANALYSIS_QUEUE_STATUS: DISCORD_ANALYSIS_QUEUE_STATUS,
	MODERATION_ACTION: DISCORD_MODERATION_ACTION,
} as const

export type EventChannelType =
	(typeof EventChannels)[keyof typeof EventChannels]
