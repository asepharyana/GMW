/**
 * The chatbot must still act on a tool call that is 99% well-formed.
 *
 * This file used to drive `parseResponse`/`parseSse`, the hand-rolled HTTP
 * parsers. Those are gone: the Vercel AI SDK now owns the wire format, so the
 * SSE reassembly and body-shape handling they covered are the provider's
 * responsibility and are tested upstream.
 *
 * What is still GMW's own code — and therefore still GMW's problem — is the
 * leniency around *arguments*. Two real failures motivated it:
 *
 *  1. A tool call whose `arguments` arrived as a JSON STRING
 *     (`{"queries":"[\"judi\"]"}`) instead of an array. The tool then ran with
 *     no arguments and the model reported a result it never obtained.
 *  2. A call with one trailing comma or a single-quoted key. The strict parser
 *     threw, the call was dropped, and a question that had an answer was
 *     answered as if there were no data.
 *
 * Both are recovered by `repairToolCall`, which is exactly the hook the SDK
 * invokes when a tool input fails schema validation.
 */
import { describe, expect, test } from "vitest"
import type { ChatbotRepository } from "../src/plugins/chatbot/index.js"
import { ChatbotService } from "../src/plugins/chatbot/index.js"

function service(): ChatbotService {
	// repairToolCall never touches the repository; an empty object is enough
	// and keeps the test free of Postgres.
	return new ChatbotService({} as ChatbotRepository, {
		baseUrl: "http://127.0.0.1:4014/v1",
		model: "text",
	})
}

type Repair = (options: {
	toolCall: { toolCallId: string; toolName: string; input: unknown }
	tools: Record<string, unknown>
	error: { message: string }
}) => Promise<{ input: string } | null>

function repair(
	input: unknown,
	toolName = "search_messages",
	knownTools: string[] = [toolName],
) {
	const fn = (
		service() as unknown as {
			repairToolCall: Repair
		}
	).repairToolCall
	return fn({
		toolCall: { toolCallId: "c1", toolName, input },
		// The repair checks only that the tool exists; the definition itself is
		// not read, so an empty object per name is enough.
		tools: Object.fromEntries(knownTools.map((name) => [name, {}])),
		error: { message: "invalid input" },
	})
}

describe("repairing malformed tool arguments", () => {
	test("valid JSON arguments are passed through unchanged", async () => {
		const out = await repair('{"query":"judi"}')
		expect(JSON.parse(out?.input ?? "{}")).toEqual({ query: "judi" })
	})

	test("a trailing comma does not drop the call", async () => {
		const out = await repair('{"query":"judi",}')
		expect(JSON.parse(out?.input ?? "{}")).toEqual({ query: "judi" })
	})

	test("single quotes and unquoted keys are read", async () => {
		const out = await repair("{limit: 5, status: 'pending'}", "get_top_flagged")
		expect(JSON.parse(out?.input ?? "{}")).toEqual({
			limit: 5,
			status: "pending",
		})
	})

	test("an array value stays an array", async () => {
		const out = await repair('{"queries":["judi","togel"]}')
		expect(JSON.parse(out?.input ?? "{}")).toEqual({
			queries: ["judi", "togel"],
		})
	})

	test("a double-encoded argument object is unwrapped", async () => {
		const out = await repair(JSON.stringify(JSON.stringify({ query: "judi" })))
		expect(JSON.parse(out?.input ?? "{}")).toEqual({ query: "judi" })
	})

	test("a single call wrapped in an array is unwrapped", async () => {
		const out = await repair('[{"query":"judi"}]')
		expect(JSON.parse(out?.input ?? "{}")).toEqual({ query: "judi" })
	})

	test("arguments that are already an object are kept", async () => {
		const out = await repair({ query: "judi" })
		expect(JSON.parse(out?.input ?? "{}")).toEqual({ query: "judi" })
	})

	test("an unknown tool is not repaired", async () => {
		const out = await repair('{"query":"judi"}', "not_a_real_tool", [
			"search_messages",
		])
		expect(out).toBeNull()
	})

	test("arguments with nothing readable are dropped, not guessed", async () => {
		// Returning `{}` here would run the tool with defaults and let the
		// model report a result it never asked for.
		const out = await repair("}{")
		expect(out).toBeNull()
	})

	test("a bare value that is not an object is dropped", async () => {
		const out = await repair("just some prose the model wrote")
		expect(out).toBeNull()
	})
})
