import type { IncomingMessage, Server } from "node:http"
import type { Duplex } from "node:stream"
import { WebSocket, WebSocketServer } from "ws"
import { z } from "zod"
import type { MessageQuery } from "../../application/messages/messages.schema.js"
import { encodeCursor } from "../../domain/utils/pagination.js"
import { createChildLogger } from "../../infrastructure/logger/index.js"
import type { UseCases } from "../composition.js"
import { setBroadcastFunctions } from "./broadcast.js"

const logger = createChildLogger("ws.server")

interface BroadcastEvent {
	type: string
	data: unknown
	timestamp: string
}

interface JsonMessage {
	type: string
	payload?: Record<string, unknown>
}

/** Validate the JSON transport before its values reach a query or frame cap. */
const streamMessagesSchema = z
	.object({
		guildId: z.string().trim().min(1).optional(),
		channelId: z.string().trim().min(1).optional(),
		cursor: z.string().optional(),
		limit: z
			.number()
			.int()
			.positive()
			.transform((value) => Math.min(value, 500))
			.default(200),
	})
	.refine(
		(value) => value.guildId || value.channelId,
		"guildId or channelId is required",
	)

/** Bound work and buffered bytes instead of retaining a queue of replays. */
const MAX_CONCURRENT_REPLAYS = 2
const MAX_BUFFERED_BYTES = 1024 * 1024

function sendJson(ws: WebSocket, value: unknown): boolean {
	if (ws.readyState !== WebSocket.OPEN) return false
	const payload = JSON.stringify(value)
	if (ws.bufferedAmount + Buffer.byteLength(payload) > MAX_BUFFERED_BYTES) {
		logger.warn(
			{ buffered: ws.bufferedAmount },
			"Disconnecting slow WebSocket client",
		)
		ws.terminate()
		return false
	}
	ws.send(payload, (err) => {
		if (err) {
			logger.debug({ err }, "WebSocket send failed")
			ws.terminate()
		}
	})
	return true
}

// Track the active WebSocket server for lifecycle management
let _wss: WebSocketServer | null = null

type MessageHandler = (
	ws: WebSocket,
	message: JsonMessage,
) => Promise<void> | void

async function sendInitialStates(
	ws: WebSocket,
	useCases: UseCases,
): Promise<void> {
	sendJson(ws, { type: "user_state", users: [] })
	try {
		const uiState = await useCases.uiState.getState()
		sendJson(ws, { type: "ui_state", state: uiState })
	} catch (err) {
		logger.warn({ err }, "Failed to send initial ui_state")
	}
}

export function closeWebSocketServer(): void {
	if (!_wss) return
	logger.info({ clients: _wss.clients.size }, "Closing WebSocket server")
	// `noServer: true` means `close()` only stops NEW upgrades: it waits for
	// clients that will never disconnect, and those upgraded sockets are exactly
	// what `httpServer.close()` waits on. Terminating them here is what lets the
	// surface drain — releasing them after awaiting that close deadlocks until
	// the failsafe timer kills the process.
	for (const client of _wss.clients) client.terminate()
	_wss.close(() => logger.info("WebSocket server closed"))
	_wss = null
}

export function createWebSocketServer(
	server: Server,
	useCases: UseCases,
): WebSocketServer {
	const frontendClients = new Set<WebSocket>()
	const replayingClients = new WeakSet<WebSocket>()
	const awaitingPong = new WeakSet<WebSocket>()
	let activeReplays = 0

	const wss = new WebSocketServer({
		noServer: true,
		perMessageDeflate: false,
		maxPayload: 64 * 1024,
	})
	_wss = wss

	// Manual upgrade routing: without this, two `ws` servers bound to the same
	// http.Server via the `server` option both register `upgrade` listeners and
	// the path-guarded one destructively rejects the other's path (400). We own
	// the upgrade event and dispatch by URL instead.
	const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		if (req.url?.split("?")[0] !== "/ws") return
		wss.handleUpgrade(req, socket, head, (ws) => {
			wss.emit("connection", ws, req)
		})
	}
	server.on("upgrade", onUpgrade)

	// Map-based dispatcher for JSON WebSocket message types
	const jsonHandlers = new Map<string, MessageHandler>()

	jsonHandlers.set("stream_messages", async (ws, message) => {
		if (ws.readyState !== WebSocket.OPEN) return

		/** Send the end-of-stream frame, reporting sent count + next cursor. */
		function sendEnd(data: Record<string, unknown>): void {
			if (ws.readyState !== WebSocket.OPEN) return
			sendJson(ws, { type: "message_snapshot_end", data })
		}

		const parsed = streamMessagesSchema.safeParse(message.payload ?? {})
		if (!parsed.success) {
			logger.debug(
				{ issues: parsed.error.issues },
				"Invalid stream_messages payload",
			)
			sendEnd({ sent: 0, nextCursor: null, error: true })
			return
		}
		const payload = parsed.data
		const { guildId, channelId } = payload
		const pageSize = 50
		const maxFrames = payload.limit

		let sent = 0
		let nextCursor: string | null = null
		if (replayingClients.has(ws) || activeReplays >= MAX_CONCURRENT_REPLAYS) {
			sendEnd({ sent: 0, nextCursor: null, error: true, busy: true })
			return
		}
		replayingClients.add(ws)
		activeReplays++
		try {
			for await (const msg of useCases.messages.streamMessages(
				{
					guildId,
					channelId,
					cursor: payload.cursor,
				} as MessageQuery,
				pageSize,
			)) {
				if (ws.readyState !== WebSocket.OPEN) break
				if (
					!msg ||
					typeof msg !== "object" ||
					!("id" in msg) ||
					!("created_at" in msg)
				) {
					logger.warn("Ignoring malformed message replay row")
					continue
				}
				// The same composite cursor as REST keeps same-millisecond messages
				// reachable when a frame cap ends a stream in the middle of a tie.
				if (!sendJson(ws, { type: "message_snapshot", data: msg })) break
				nextCursor = encodeCursor(msg)
				sent++
				if (sent >= maxFrames) break
			}
			sendEnd({ sent, nextCursor })
		} catch (err) {
			logger.error({ err }, "stream_messages failed")
			sendEnd({ sent, nextCursor, error: true })
		} finally {
			activeReplays--
			replayingClients.delete(ws)
		}
	})

	wss.on("connection", (ws: WebSocket) => {
		frontendClients.add(ws)
		ws.on("pong", () => awaitingPong.delete(ws))
		logger.info(`Frontend client connected (${frontendClients.size} total)`)
		// Send initial states (user, ui) — fire-and-forget
		sendInitialStates(ws, useCases).catch((err) =>
			logger.error({ err }, "sendInitialStates failed"),
		)

		ws.on("message", (data: Buffer) => {
			// Handle JSON messages from browser
			if (
				typeof data === "string" ||
				(Buffer.isBuffer(data) && data.length > 0 && data[0] === 0x7b)
			) {
				try {
					const message = JSON.parse(data.toString())
					const handler = jsonHandlers.get(message.type)
					if (handler) {
						Promise.resolve(handler(ws, message)).catch((err: Error) => {
							logger.error({ err }, "JSON message handler failed")
						})
					}
				} catch (err) {
					logger.debug({ err }, "Failed to parse WebSocket message as JSON")
				}
			}
		})

		ws.on("close", () => {
			frontendClients.delete(ws)
			logger.info(
				`Frontend client disconnected (${frontendClients.size} total)`,
			)
		})

		ws.on("error", (err: Error) => {
			logger.error({ err }, "WebSocket client error")
			frontendClients.delete(ws)
		})
	})

	// Heartbeat every 30s — frontend clients only
	const heartbeatInterval = setInterval(() => {
		for (const client of frontendClients) {
			if (awaitingPong.has(client)) {
				client.terminate()
				continue
			}
			if (sendJson(client, { type: "heartbeat" })) {
				awaitingPong.add(client)
				client.ping()
			}
		}
	}, 30_000)

	// Don't let the interval keep the process alive after wss closes
	heartbeatInterval.unref()

	// JSON event broadcast — frontend clients only
	function broadcast(event: Omit<BroadcastEvent, "timestamp">) {
		const payload = {
			...event,
			timestamp: new Date().toISOString(),
		}
		for (const client of frontendClients) {
			if (client.readyState === WebSocket.OPEN) {
				try {
					sendJson(client, payload)
				} catch (err) {
					logger.error({ err }, "Failed to broadcast to client")
				}
			}
		}
	}

	// The JSON transport is the only one: `broadcastEvent` is what every module
	// calls, and the binary channel that used to be injected beside it had no
	// caller at all. See the note in `broadcast.ts`.
	setBroadcastFunctions((type: string, data: unknown) =>
		broadcast({ type, data }),
	)

	// Cleanup on close
	wss.on("close", () => {
		clearInterval(heartbeatInterval)
		server.off("upgrade", onUpgrade)
		frontendClients.clear()
		if (_wss === wss || _wss === null) setBroadcastFunctions(() => {})
	})

	logger.info({ path: "/ws" }, "WebSocket server created")

	return wss
}
