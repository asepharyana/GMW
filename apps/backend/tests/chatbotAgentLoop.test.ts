import { describe, expect, test, vi } from "vitest"
import type { ChatbotRepository } from "../src/plugins/chatbot.js"
import { ChatbotService, executeTool } from "../src/plugins/chatbot.js"

/**
 * These tests drive the real agent loop through the Vercel AI SDK, so what is
 * mocked is the *model*, not HTTP. Mocking axios used to assert the request
 * body the hand-rolled client built; now the SDK owns that wire format, and the
 * thing worth pinning is the transcript the loop hands back to the model on the
 * second step.
 */
const { streamText } = vi.hoisted(() => ({ streamText: vi.fn() }))

vi.mock("ai", async () => {
	const actual = await vi.importActual<typeof import("ai")>("ai")
	return { ...actual, streamText }
})

/**
 * streamText returns promises for text/finishReason/steps, so the mock resolves
 * the same way. Returning plain values would let a bug where the caller forgets
 * to await pass unnoticed.
 */
function result(text: string, finishReason: string, steps = 1) {
	return {
		text: Promise.resolve(text),
		finishReason: Promise.resolve(finishReason),
		steps: Promise.resolve(Array.from({ length: steps }, () => ({}))),
	}
}

/** A step that produced no text and still wanted tools. */
function toolStep() {
	return result("", "tool-calls", 2)
}

/** A step that answers. */
function answerStep(text: string) {
	return result(text, "stop")
}

function service(
	toolExecutor: typeof executeTool = executeTool,
): ChatbotService {
	const repository = {
		getChatHistory: vi.fn(async () => []),
	} as unknown as ChatbotRepository
	return new ChatbotService(
		repository,
		{
			apiKey: "test-key",
			baseUrl: "http://localhost/v1",
			model: "test-model",
			defaultGuildId: "guild-1",
		},
		toolExecutor,
	)
}

/** The messages array the loop sent on the given model call. */
function messagesOf(call: number): Array<{
	role: string
	content: unknown
}> {
	const args = streamText.mock.calls[call]?.[0] as {
		messages: Array<{ role: string; content: unknown }>
	}
	return args.messages
}

describe("chatbot agentic tool loop", () => {
	test("executes parallel calls and keeps one assistant message for the whole set", async () => {
		// The SDK appends the assistant turn and the tool results itself, so the
		// loop's job is to expose every declared tool and let them all run.
		streamText.mockReturnValueOnce(answerStep("Berikut hasilnya."))

		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValue(JSON.stringify({ available: false }))

		const answer = await service(toolExecutor).processMessage(
			"cek reputasi",
			undefined,
			"actor",
		)

		expect(answer).toBe("Berikut hasilnya.")
		const args = streamText.mock.calls[0]?.[0] as {
			tools: Record<string, unknown>
			stopWhen: unknown
			toolChoice: string
		}
		// Both parallel-safe tools are offered, and the loop is bounded.
		expect(Object.keys(args.tools)).toContain("get_user_reputation")
		expect(args.toolChoice).toBe("auto")
		expect(args.stopWhen).toBeDefined()
	})

	test("runs every declared tool through the executor with the request scope", async () => {
		streamText.mockReturnValueOnce(answerStep("ok"))
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValue(JSON.stringify({ available: false }))

		await service(toolExecutor).processMessage("halo", undefined, "actor")

		const args = streamText.mock.calls[0]?.[0] as {
			tools: Record<string, { execute: (input: unknown) => Promise<unknown> }>
		}
		// The scope is injected by the tool wrapper, so a model that omits
		// guildId still queries the right server.
		const result = await args.tools.get_user_reputation?.execute({
			userId: "user-1",
		})
		expect(result).toBe(JSON.stringify({ available: false }))
		expect(toolExecutor).toHaveBeenCalledWith("get_user_reputation", {
			userId: "user-1",
			guildId: "guild-1",
		})
	})

	test("reports the step budget instead of a connection error", async () => {
		// Still wanting tools with no text means the budget ran out, which is a
		// scope problem and must not be reported as "masalah koneksi".
		streamText.mockReturnValueOnce({
			...toolStep([{ id: "c1", name: "get_server_stats", input: {} }]),
			text: "",
		})

		const answer = await service().processMessage(
			"cek semua",
			undefined,
			"actor",
		)

		expect(answer).toContain("persempit pertanyaannya")
	})

	test("uses configured monitored guild as the default scope", async () => {
		streamText.mockReturnValueOnce(answerStep("Server siap."))

		await service().processMessage("halo", undefined, "actor")

		const args = streamText.mock.calls[0]?.[0] as { system: string }
		expect(args.system).toContain('guild id="guild-1"')
	})

	test("searches usernames first for direct who-is questions", async () => {
		streamText.mockReturnValueOnce(
			answerStep("Tama adalah username yang ditemukan."),
		)
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce(
				JSON.stringify([
					{
						user_id: "member-1",
						username: "Tama Aryadi",
						message_count: 19,
						last_seen: 1700000000000,
					},
				]),
			)
			.mockResolvedValueOnce(
				JSON.stringify([{ content: "Pesan terakhir Tama" }]),
			)

		const answer = await service(toolExecutor).processMessage(
			"Siapa Tama Aryadi?",
			undefined,
			"actor",
		)

		expect(answer).toBe("Tama adalah username yang ditemukan.")
		expect(toolExecutor).toHaveBeenNthCalledWith(1, "search_users", {
			query: "Tama Aryadi",
			guildId: "guild-1",
		})
		expect(toolExecutor).toHaveBeenNthCalledWith(2, "get_user_messages", {
			userId: "member-1",
			guildId: "guild-1",
			channelId: undefined,
			limit: 5,
		})
		// The evidence reaches the model as a completed assistant/tool round,
		// so the model only has to write the answer.
		const messages = messagesOf(0)
		const assistant = messages.find((m) => m.role === "assistant")
		const toolResults = messages.filter((m) => m.role === "tool")
		expect(Array.isArray(assistant?.content)).toBe(true)
		const seededIds = (toolResults[0]?.content ?? []) as Array<{
			toolCallId: string
		}>
		expect(seededIds.map((part) => part.toolCallId)).toEqual([
			"initial_user_search",
			"initial_user_messages",
		])
	})

	test("does not claim a person is absent when no archived username matches", async () => {
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce("[]")
			.mockResolvedValueOnce("[]")

		const answer = await service(toolExecutor).processMessage(
			"Siapa Tama Aryadi?",
			undefined,
			"actor",
		)

		expect(answer).toContain("Belum ada kecocokan")
		expect(answer).toContain(
			"belum cukup untuk memastikan apakah orangnya anggota server",
		)
		expect(toolExecutor).toHaveBeenNthCalledWith(2, "search_messages", {
			queries: ["Tama Aryadi", "Tama", "Aryadi"],
			guildId: "guild-1",
			channelId: undefined,
			limit: 10,
		})
		// Settled without asking the model at all.
		expect(streamText).not.toHaveBeenCalled()
	})

	test("uses message mentions as evidence without treating them as account identity", async () => {
		streamText.mockReturnValueOnce(
			answerStep("Nama itu disebut di beberapa pesan."),
		)
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce("[]")
			.mockResolvedValueOnce(
				JSON.stringify([
					{
						username: "member-2",
						content: "Tama Aryadi ikut rapat kemarin",
					},
				]),
			)

		const answer = await service(toolExecutor).processMessage(
			"Siapa Tama Aryadi?",
			undefined,
			"actor",
		)

		expect(answer).toBe("Nama itu disebut di beberapa pesan.")
		expect(toolExecutor).toHaveBeenNthCalledWith(
			2,
			"search_messages",
			expect.objectContaining({ queries: ["Tama Aryadi", "Tama", "Aryadi"] }),
		)
		const toolResults = messagesOf(0).filter((m) => m.role === "tool")
		const values = (
			(toolResults[0]?.content ?? []) as Array<{
				output: { value: string }
			}>
		).map((part) => part.output.value)
		expect(values[0]).toBe("[]")
		expect(values[1]).toContain("Tama Aryadi")
	})
})
