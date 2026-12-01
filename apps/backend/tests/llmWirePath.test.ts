/**
 * Pin the wire format the SDK actually sends to GMW's model router.
 *
 * The other chatbot/moderation tests mock the model, so they prove the loop's
 * logic but say nothing about the HTTP conversation. That gap matters here for
 * a concrete reason: the router answers with SSE *even when asked for a
 * non-streamed body*, so a `generateText` call reads `data: {...}` as JSON and
 * dies with "Invalid JSON response" — which is why both call sites use
 * `streamText`. This drives the real SDK against a real server emitting real
 * SSE, so a future switch back to a non-streaming helper fails loudly here
 * instead of silently degrading the chatbot to canned replies in production.
 */
import { createServer, type Server } from "node:http"
import { isStepCount, jsonSchema, streamText, tool } from "ai"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { createAiLanguageModel } from "../src/core/ai/provider.js"

const frames = (chunks: string[]) =>
	chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")

let server: Server
let baseUrl: string
let requests: Array<Record<string, unknown>> = []

beforeAll(async () => {
	server = createServer((req, res) => {
		let body = ""
		req.on("data", (d) => {
			body += d
		})
		req.on("end", () => {
			const parsed = JSON.parse(body || "{}")
			requests.push({ url: req.url, ...parsed })
			const wantsTools = JSON.stringify(parsed.messages ?? []).includes(
				'"role":"tool"',
			)
			res.writeHead(200, {
				"Content-Type": "text/event-stream",
				"Cache-Control": "no-cache",
			})
			if (!wantsTools && parsed.tools?.length) {
				// First step: think a little, then ask for two tools in parallel.
				res.write(
					frames([
						{
							id: "1",
							choices: [
								{
									delta: {
										reasoning_content: "perlu cek dua user",
									},
								},
							],
						},
						{
							id: "1",
							choices: [
								{
									delta: {
										tool_calls: [
											{
												index: 0,
												id: "call_a",
												type: "function",
												function: {
													name: "lookup",
													arguments: '{"userId":"u1"}',
												},
											},
										],
									},
								},
							],
						},
						{
							id: "1",
							choices: [
								{
									delta: {
										tool_calls: [
											{
												index: 1,
												id: "call_b",
												type: "function",
												function: {
													name: "lookup",
													arguments: '{"userId":"u2"}',
												},
											},
										],
									},
								},
							],
						},
						{
							id: "1",
							choices: [{ delta: {}, finish_reason: "tool_calls" }],
						},
					]),
				)
			} else {
				// Final step: the answer, split across frames.
				res.write(
					frames([
						{
							id: "2",
							choices: [{ delta: { content: "Hasil: " } }],
						},
						{ id: "2", choices: [{ delta: { content: "u1 dan u2." } }] },
						{ id: "2", choices: [{ delta: {}, finish_reason: "stop" }] },
					]),
				)
			}
			res.write("data: [DONE]\n\n")
			res.end()
		})
	})

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve)
	})
	const address = server.address() as { port: number }
	baseUrl = `http://127.0.0.1:${address.port}/v1`
})

afterAll(async () => {
	await new Promise<void>((resolve, reject) => {
		server.close((err) => (err ? reject(err) : resolve()))
	})
})

function model() {
	return createAiLanguageModel({
		apiKey: "wire-test-key",
		baseUrl,
		model: "stub-model",
		name: "wire-test",
		disableThinking: true,
	})
}

const lookupTool = (executed: string[]) =>
	tool({
		description: "lookup a user",
		inputSchema: jsonSchema<{ userId: string }>({
			type: "object",
			properties: { userId: { type: "string" } },
			required: ["userId"],
		}),
		execute: async ({ userId }) => {
			executed.push(userId)
			return `data-${userId}`
		},
	})

describe("SDK wire path against an SSE-only router", () => {
	test("a plain completion is collected from SSE deltas", async () => {
		requests = []
		const result = streamText({
			model: model(),
			system: "verdict",
			messages: [{ role: "user", content: "judge this" }],
			maxRetries: 0,
		})
		let text = ""
		for await (const part of result.fullStream) {
			if (part.type === "text-delta") text += part.text
		}
		expect(text).toContain("u1")
		// Reasoning must not leak into the answer: a reasoning model emits
		// content:null while it thinks, and merging the two put a thinking
		// brace in front of the JSON the verdict parser scans.
		expect(text).not.toContain("perlu cek")
	})

	test("disableThinking is expressed as a request-body transform", async () => {
		requests = []
		const result = streamText({
			model: model(),
			messages: [{ role: "user", content: "x" }],
			maxRetries: 0,
		})
		await result.text
		const sent = requests.at(-1) as Record<string, unknown>
		expect(sent.reasoning_effort).toBe("none")
		expect(sent.chat_template_kwargs).toEqual({ enable_thinking: false })
	})

	test("parallel tool calls run, and the transcript keeps one assistant turn", async () => {
		requests = []
		const executed: string[] = []
		const result = streamText({
			model: model(),
			messages: [{ role: "user", content: "cek dua user" }],
			tools: { lookup: lookupTool(executed) },
			stopWhen: isStepCount(6),
			maxRetries: 0,
		})
		const text = await result.text

		expect(text).toContain("u1")
		expect(executed).toEqual(["u1", "u2"])
		expect(requests).toHaveLength(2)

		const second = requests.at(-1) as {
			messages?: Array<Record<string, unknown>>
		}
		const messages = second.messages ?? []
		const assistant = messages.filter((m) => m.role === "assistant")
		const toolResults = messages.filter((m) => m.role === "tool")

		// The API contract: ONE assistant message carrying the whole call set,
		// then one result per call. The hand-rolled loop violated this and the
		// model answered nothing.
		expect(assistant).toHaveLength(1)
		expect((assistant[0]?.tool_calls ?? []).length).toBe(2)
		expect(toolResults).toHaveLength(2)
		expect(JSON.stringify(toolResults)).toContain("data-u1")
		expect(JSON.stringify(toolResults)).toContain("data-u2")
	})
})
