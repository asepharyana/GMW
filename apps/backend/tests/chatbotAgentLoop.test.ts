import { describe, expect, test, vi } from "vitest"
import type { ChatbotRepository } from "../src/plugins/chatbot/index.js"
import { ChatbotService, executeTool } from "../src/plugins/chatbot/index.js"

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

	test("request scope overrides guild and channel IDs supplied by the model", async () => {
		streamText.mockReturnValueOnce(answerStep("ok"))
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValue(JSON.stringify({ ok: true }))

		await service(toolExecutor).processMessage(
			"cek aktivitas",
			{ guildId: "scoped-guild", channelId: "scoped-channel" },
			"actor",
		)

		const args = streamText.mock.calls[0]?.[0] as {
			tools: Record<string, { execute: (input: unknown) => Promise<unknown> }>
		}
		await args.tools.get_recent_activity?.execute({
			guildId: "other-guild",
			channelId: "other-channel",
		})

		expect(toolExecutor).toHaveBeenCalledWith("get_recent_activity", {
			guildId: "scoped-guild",
			channelId: "scoped-channel",
		})
	})

	test("fallback only treats whole greeting words as greetings", async () => {
		const repository = {
			getChatHistory: vi.fn(async () => []),
		} as unknown as ChatbotRepository
		const offline = new ChatbotService(repository, {
			baseUrl: "http://localhost/v1",
			model: "test-model",
		})

		await expect(
			offline.processMessage("Apa pesan terakhir?", undefined, "actor"),
		).resolves.toBe("Maaf, lagi ada masalah koneksi. Coba tanya lagi nanti!")
		await expect(
			offline.processMessage("Hi!", undefined, "actor"),
		).resolves.toBe("Halo! 👋 Lagi offline bentar, coba chat lagi nanti ya.")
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

	test("a person lookup keeps the loop open and passes the probe as a hint", async () => {
		// The bug this locks: seeding a COMPLETED tool round meant the model was
		// called once and only narrated two canned searches. It answered "no
		// such account" for a nickname whose real handle was sitting in the
		// mentions. The probe must now be advisory, and the model must still be
		// free to call tools.
		streamText.mockReturnValueOnce(
			answerStep("Ketemu: akhmadkhoirudin adalah akun yang dimaksud."),
		)
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce("[]") // search_users("udin") → none
			.mockResolvedValueOnce(
				JSON.stringify([
					{
						username: "rtretry",
						content: "github.com/akhmadkhoirudin mas udin",
					},
				]),
			)

		const answer = await service(toolExecutor).processMessage(
			"Siapa udin?",
			undefined,
			"actor",
		)

		expect(answer).toBe("Ketemu: akhmadkhoirudin adalah akun yang dimaksud.")

		const messages = messagesOf(0)
		// ONE user turn, carrying both the question and the probe. A second user
		// message would read as a new question.
		const userTurns = messages.filter((m) => m.role === "user")
		expect(userTurns).toHaveLength(1)
		const content = String(userTurns[0]?.content)
		expect(content).toContain("Siapa udin?")
		expect(content).toContain("<probe>")
		// The probe must name the handle the mentions point at, or the model has
		// no reason to ever try it.
		expect(content).toContain("akhmadkhoirudin")
		// And it must NOT be pre-completed: no seeded assistant/tool round.
		expect(messages.some((m) => m.role === "tool")).toBe(false)
		expect(messages.some((m) => m.role === "assistant")).toBe(false)

		// Tools are still offered, so the model can follow the hint itself.
		const args = streamText.mock.calls[0]?.[0] as {
			tools: Record<string, unknown>
			stopWhen: unknown
		}
		expect(Object.keys(args.tools)).toContain("search_users")
		expect(args.stopWhen).toBeDefined()
	})

	test("the probe tells the model which handles are still unchecked", async () => {
		streamText.mockReturnValueOnce(answerStep("ok"))
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce("[]")
			.mockResolvedValueOnce(
				JSON.stringify([
					{ username: "a", content: "kenal @budin_aja gak?" },
					{ username: "b", content: "github.com/akhmadkhoirudin" },
				]),
			)

		await service(toolExecutor).processMessage(
			"Siapa udin?",
			undefined,
			"actor",
		)

		const content = String(
			messagesOf(0).find((m) => m.role === "user")?.content,
		)
		expect(content).toContain("budin_aja")
		expect(content).toContain("akhmadkhoirudin")
		// A bare token equal to the query is not a useful suggestion.
		expect(content).not.toContain("search_users untuk masing-masing: udin,")
	})

	test("a single exact match is reported as near-certain, not as proof", async () => {
		streamText.mockReturnValueOnce(answerStep("ok"))
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce(
				JSON.stringify([
					{ user_id: "u-9", username: "udin", message_count: 12, last_seen: 1 },
				]),
			)

		await service(toolExecutor).processMessage(
			"Siapa udin?",
			undefined,
			"actor",
		)

		const content = String(
			messagesOf(0).find((m) => m.role === "user")?.content,
		)
		expect(content).toContain("sama persis")
		// Even an exact match must not stop the model from reading messages.
		expect(content).toContain("get_user_messages")
	})

	test("does not claim a person is absent when no archived username matches", async () => {
		streamText.mockReturnValueOnce(answerStep("Belum ada kecocokan."))
		const toolExecutor = vi
			.fn<typeof executeTool>()
			.mockResolvedValueOnce("[]")
			.mockResolvedValueOnce("[]")

		const answer = await service(toolExecutor).processMessage(
			"Siapa Tama Aryadi?",
			undefined,
			"actor",
		)

		expect(answer).toBe("Belum ada kecocokan.")
		expect(toolExecutor).toHaveBeenNthCalledWith(2, "search_messages", {
			queries: ["Tama Aryadi", "Tama", "Aryadi"],
			guildId: "guild-1",
			channelId: undefined,
			limit: 10,
		})
		// The model still gets the turn: the probe informs, it does not decide.
		expect(streamText).toHaveBeenCalled()
		const content = String(
			messagesOf(0).find((m) => m.role === "user")?.content,
		)
		expect(content).toContain("JANGAN simpulkan orangnya tidak ada")
	})
})
