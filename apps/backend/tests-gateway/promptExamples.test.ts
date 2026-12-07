import { expect, test } from "vitest"
import {
	actionForCategories,
	buildSystemPrompt,
	CHANNEL_CONTEXT_RULES,
	EXAMPLES,
	HISTORY_RULES,
	LINK_RULES,
	MEDIA_RULES,
	OUTPUT_CONTRACT,
	POLICY_VERSION,
	parseVerdicts,
	SYSTEM_RULES,
} from "../src/plugins/ai-moderation/index.js"

test("every policy example has a complete, evidence-grounded parser-compatible result", () => {
	const examples = EXAMPLES.split("INPUT: ").slice(1)
	expect(examples.length).toBeGreaterThan(0)
	const ids = new Set<string>()
	for (const example of examples) {
		const [input, output] = example.split("\nOUTPUT: ")
		expect(output, `missing output for ${input}`).toBeDefined()
		const id = input.match(/<message id="([^"]+)"/)?.[1]
		expect(id).toBeDefined()
		if (!id || !output) throw new Error("Incomplete policy example")
		expect(ids.has(id)).toBe(false)
		ids.add(id)
		const raw = JSON.parse(output)
		expect(raw.results).toHaveLength(1)
		const result = raw.results[0]
		expect(result.message_id).toBe(id)
		expect(result.policy_version).toBe(POLICY_VERSION)
		for (const evidence of result.evidence) {
			expect(input).toContain(evidence)
		}
		expect(result.action).toBe(
			actionForCategories(result.categories, result.status),
		)
		const parsed = parseVerdicts(output, [id], 1)
		expect(parsed.batchFailed).toBe(false)
		expect(parsed.verdicts[0].status).toBe(result.status)
	}
})

for (const mode of ["text", "mixed"] as const) {
	for (const history of [false, true]) {
		for (const channelCulture of [undefined, "Kanal diskusi pemrograman."]) {
			test(`prompt assembly: ${mode}, history=${history}, culture=${Boolean(channelCulture)}`, () => {
				const prompt = buildSystemPrompt({ mode, history, channelCulture })
				const blocks = [SYSTEM_RULES, LINK_RULES, CHANNEL_CONTEXT_RULES]
				if (mode === "mixed") blocks.push(MEDIA_RULES)
				if (history) blocks.push(HISTORY_RULES)
				blocks.push(EXAMPLES)
				let previous = -1
				for (const block of blocks) {
					const position = prompt.indexOf(block)
					expect(position).toBeGreaterThan(previous)
					expect(prompt.indexOf(block, position + block.length)).toBe(-1)
					previous = position
				}
				expect(prompt.includes(MEDIA_RULES)).toBe(mode === "mixed")
				expect(prompt.includes(HISTORY_RULES)).toBe(history)
				if (channelCulture) {
					expect(prompt.indexOf(channelCulture)).toBeGreaterThan(previous)
				}
				expect(prompt.endsWith(OUTPUT_CONTRACT)).toBe(true)
			})
		}
	}
}
