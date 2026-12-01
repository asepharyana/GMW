import { once } from "node:events"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, expect, it, vi } from "vitest"
import { WebSocket, type WebSocketServer } from "ws"
import type { UseCases } from "../src/presentation/composition.js"
import { broadcastEvent } from "../src/presentation/ws/broadcast.js"
import {
	closeWebSocketServer,
	createWebSocketServer,
} from "../src/presentation/ws/server.js"

let server: http.Server
let wss: WebSocketServer
const clients: WebSocket[] = []

afterEach(async () => {
	for (const client of clients.splice(0)) client.terminate()
	closeWebSocketServer()
	if (server)
		await new Promise<void>((resolve) => server.close(() => resolve()))
})

async function start(streamMessages = vi.fn(async function* () {})) {
	server = http.createServer()
	wss = createWebSocketServer(server, {
		messages: { streamMessages },
		uiState: { getState: async () => ({}) },
	} as unknown as UseCases)
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
}

async function connect() {
	const { port } = server.address() as AddressInfo
	const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
	clients.push(ws)
	await once(ws, "open")
	return ws
}

const replay = JSON.stringify({
	type: "stream_messages",
	payload: { guildId: "g" },
})

it("bounds replay work during a flood and releases capacity after completion", async () => {
	let release!: () => void
	const blocked = new Promise<void>((resolve) => {
		release = resolve
	})
	const streamMessages = vi.fn(async function* () {
		await blocked
		yield undefined
	})
	await start(streamMessages)
	const first = await connect()
	const second = await connect()
	const third = await connect()
	const frames: any[] = []
	for (const ws of [first, second, third])
		ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())))
	try {
		first.send(replay)
		await vi.waitFor(() => expect(streamMessages).toHaveBeenCalledTimes(1))
		second.send(replay)
		await vi.waitFor(() => expect(streamMessages).toHaveBeenCalledTimes(2))
		for (let i = 0; i < 200; i++) first.send(replay)
		third.send(replay)
		await vi.waitFor(() =>
			expect(frames.filter((f) => f.data?.busy)).toHaveLength(201),
		)
		expect(streamMessages).toHaveBeenCalledTimes(2)
		release()
		await vi.waitFor(() =>
			expect(
				frames.filter((f) => f.type === "message_snapshot_end" && !f.data.busy),
			).toHaveLength(2),
		)
		third.send(replay)
		await vi.waitFor(() => expect(streamMessages).toHaveBeenCalledTimes(3))
	} finally {
		release()
	}
})

it("terminates a slow consumer before adding more broadcast bytes", async () => {
	await start()
	const client = await connect()
	const peer = [...wss.clients][0]
	Object.defineProperty(peer, "bufferedAmount", { get: () => 1024 * 1024 })
	const closed = once(client, "close")
	broadcastEvent("message_created", { id: "m1" })
	await closed
	expect(peer.readyState).not.toBe(WebSocket.OPEN)
})

it("rejects oversized frames without dispatching replay work", async () => {
	const streamMessages = vi.fn(async function* () {})
	await start(streamMessages)
	const client = await connect()
	const closed = once(client, "close")
	client.send(
		JSON.stringify({
			type: "stream_messages",
			payload: { guildId: "g".repeat(70_000) },
		}),
	)
	const [code] = await closed
	expect(code).toBe(1009)
	expect(streamMessages).not.toHaveBeenCalled()
})

it("removes upgrade listeners when the WebSocket server closes", async () => {
	await start()
	expect(server.listenerCount("upgrade")).toBe(1)
	const closed = once(wss, "close")
	closeWebSocketServer()
	await closed
	expect(server.listenerCount("upgrade")).toBe(0)
})
