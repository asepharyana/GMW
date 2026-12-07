import Redis from "ioredis"
import type {
	MessageRecord,
	ModerationAction,
} from "../contracts/moderation-types.js"
import { type CustomLogger, createChildLogger } from "../logger/index.js"
import { type DiscordGatewayEvent, EventChannels } from "./eventTypes.js"

export class RedisEventPublisher {
	private redis: Redis
	private logger: CustomLogger

	constructor(redisUrl: string, logger: CustomLogger) {
		// Live updates are disposable: never retain an unbounded offline queue.
		this.redis = new Redis(redisUrl, {
			enableOfflineQueue: false,
			commandTimeout: 5_000,
			maxRetriesPerRequest: 1,
		})
		this.logger = logger

		this.redis.on("error", (err) => {
			this.logger.error({ err }, "Redis connection error")
		})

		this.redis.on("connect", () => {
			this.logger.info("Redis connected")
		})
	}

	async publish(channel: string, event: DiscordGatewayEvent): Promise<void> {
		try {
			await this.redis.publish(channel, JSON.stringify(event))
		} catch (error) {
			this.logger.error(
				{ error, channel, eventType: event.type },
				"Failed to publish event",
			)
		}
	}

	async close(): Promise<void> {
		this.redis.disconnect()
	}
}

/**
 * The publisher side of the event bus.
 *
 * One method per event the SPA actually renders — a message arriving, changing,
 * being judged, being deleted, a moderation action landing, and the queue
 * snapshot the ribbon draws. Everything else the gateway observes (reactions,
 * threads, presence, member joins, attachments) is stored but not streamed:
 * no dashboard component subscribes to it, so publishing it was a Redis round
 * trip and a WS frame per event for nothing. See `eventTypes.ts`.
 */
export class EventBroadcaster {
	private publisher: RedisEventPublisher
	private logger = createChildLogger("event-broadcaster")

	constructor(publisher: RedisEventPublisher) {
		this.publisher = publisher
	}

	private publish(channel: string, type: string, data: unknown): Promise<void> {
		return this.publisher.publish(channel, {
			type,
			data,
			timestamp: Date.now(),
			source: "discord-gateway",
		})
	}

	async messageCreated(data: MessageRecord): Promise<void> {
		this.logger.debug({ id: data.id }, "Publishing message_created")
		await this.publish(EventChannels.MESSAGE_CREATED, "message_created", data)
	}

	async messageUpdated(
		data: Partial<MessageRecord> & { id: string },
	): Promise<void> {
		this.logger.debug({ id: data.id }, "Publishing message_updated")
		await this.publish(EventChannels.MESSAGE_UPDATED, "message_updated", data)
	}

	async messageDeleted(data: {
		id: string
		deleted_at: number
	}): Promise<void> {
		this.logger.debug({ id: data.id }, "Publishing message_deleted")
		await this.publish(EventChannels.MESSAGE_DELETED, "message_deleted", data)
	}

	async messageAnalyzed(data: MessageRecord): Promise<void> {
		this.logger.debug({ id: data.id }, "Publishing message_analyzed")
		await this.publish(EventChannels.MESSAGE_ANALYZED, "message_analyzed", data)
	}

	async moderationAction(data: ModerationAction): Promise<void> {
		this.logger.debug({ id: data.id }, "Publishing moderation_action")
		await this.publish(
			EventChannels.MODERATION_ACTION,
			"moderation_action",
			data,
		)
	}

	async analysisQueueStatus(data: Record<string, unknown>): Promise<void> {
		await this.publish(
			EventChannels.ANALYSIS_QUEUE_STATUS,
			"analysis_queue_status",
			data,
		)
	}

	async close(): Promise<void> {
		this.logger.debug("Closing event broadcaster")
		await this.publisher.close()
	}
}
