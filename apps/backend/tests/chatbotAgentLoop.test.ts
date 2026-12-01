import { beforeEach, describe, expect, test, vi } from "vitest"
import type { ChatbotRepository } from "../src/plugins/chatbot.js"
import { ChatbotService } from "../src/plugins/chatbot.js"

const { post } = vi.hoisted(() => ({ post: vi.fn() }))

vi.mock("axios", () => ({ default: { post } }))

function completion(message: Record<string, unknown>): string {
	return JSON.stringify({ choices: [{ message }] })
}

function service(): ChatbotService {
	const repository = {
		getChatHistory: vi.fn(async () => []),
	} as unknown as ChatbotRepository
	return new ChatbotService(repository, {
		apiKey: "test-key",
		baseUrl: "http://localhost/v1",
		model: "test-model",
		defaultGuildId: "guild-1",
	})
}

describe("chatbot agentic tool loop", () => {
	beforeEach(() => post.mockReset())

	test("executes parallel calls and sends a valid assistant/tool message sequence", async () => {
		post
			.mockResolvedValueOnce({
				data: completion({
					content: null,
					tool_calls: [
						{
							id: "call-1",
							type: "function",
							function: {
								name: "get_user_reputation",
								arguments: '{"userId":"user-1"}',
							},
						},
						{
							id: "call-2",
							type: "function",
							function: {
								name: "get_user_reputation",
								arguments: '{"userId":"user-2"}',
							},
						},
					],
				}),
			})
			.mockResolvedValueOnce({
				data: completion({ content: "Berikut hasilnya.", tool_calls: [] }),
			})

		const answer = await service().processMessage(
			"cek reputasi",
			undefined,
			"actor",
		)

		expect(answer).toBe("Berikut hasilnya.")
		expect(post).toHaveBeenCalledTimes(2)
		const secondRequest = post.mock.calls[1]?.[1] as {
			messages: Array<{
				role: string
				content?: string | null
				tool_call_id?: string
				tool_calls?: Array<{ id: string }>
			}>
		}
		const assistantCall = secondRequest.messages.find(
			(message) => message.role === "assistant",
		)
		expect(assistantCall?.tool_calls?.map((call) => call.id)).toEqual([
			"call-1",
			"call-2",
		])
		expect(
			secondRequest.messages
				.filter((message) => message.role === "tool")
				.map((message) => message.tool_call_id),
		).toEqual(["call-1", "call-2"])
		expect(
			secondRequest.messages
				.filter((message) => message.role === "tool")
				.every((message) => message.content?.includes('"available":false')),
		).toBe(true)
	})

	test("uses configured monitored guild as the default scope", async () => {
		post.mockResolvedValueOnce({
			data: completion({ content: "Server siap.", tool_calls: [] }),
		})

		await service().processMessage("halo", undefined, "actor")

		const request = post.mock.calls[0]?.[1] as {
			messages: Array<{ role: string; content?: string }>
		}
		expect(request.messages[0]?.content).toContain('guild id="guild-1"')
	})
})
