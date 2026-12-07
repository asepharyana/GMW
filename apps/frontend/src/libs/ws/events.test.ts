import { describe, expect, test } from "vitest"
import { DISCORD_CHANNEL_TO_WS_EVENT } from "../../../../backend/src/core/contracts/redis-channels"
import type { TWsEventType } from "./types"

/**
 * The wire has two ends, and they must name the same events.
 *
 * The backend maps each Redis channel to a WS event name
 * (`DISCORD_CHANNEL_TO_WS_EVENT`); the SPA declares the names it can subscribe
 * to (`TWsEventType`). Those two lists were maintained by hand in separate
 * packages, and the drift was real: seventeen events were declared here while
 * the backend published — or had a publisher for — a different subset, so a
 * subscriber could wait forever for a frame nothing sent.
 *
 * `heartbeat` is the one name with no Redis channel: the backend's `/ws` server
 * sends it directly every 30s, not through the bus. It is listed explicitly
 * rather than derived, so adding a socket-originated frame is a deliberate act.
 */
const SOCKET_ORIGINATED = ["heartbeat"] as const

describe("/ws event contract", () => {
	test("every declared event has a backend publisher", () => {
		const published = new Set(Object.values(DISCORD_CHANNEL_TO_WS_EVENT))
		// Typed as a value list so a rename in `types.ts` fails here, not at runtime.
		const declared: TWsEventType[] = [
			"message_created",
			"message_updated",
			"message_deleted",
			"message_analyzed",
			"analysis_queue_status",
			"moderation_action",
			"heartbeat",
		]
		const orphans = declared.filter(
			(type) =>
				!published.has(type) &&
				!SOCKET_ORIGINATED.includes(type as (typeof SOCKET_ORIGINATED)[number]),
		)
		expect(orphans, "declared in the SPA but never published").toEqual([])
	})

	test("every published event is declared by the SPA", () => {
		// A published event nobody can subscribe to is a Redis round trip and a
		// WS frame per occurrence to update nothing.
		const declared = new Set<string>([
			"message_created",
			"message_updated",
			"message_deleted",
			"message_analyzed",
			"analysis_queue_status",
			"moderation_action",
			"heartbeat",
		])
		const undeclared = Object.values(DISCORD_CHANNEL_TO_WS_EVENT).filter(
			(type) => !declared.has(String(type)),
		)
		expect(undeclared, "published but not declared in the SPA").toEqual([])
	})
})
