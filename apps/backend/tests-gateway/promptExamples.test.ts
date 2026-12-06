import { expect, test } from "vitest"
import {
	actionForCategories,
	EXAMPLES,
	POLICY_VERSION,
	parseVerdicts,
} from "../src/plugins/ai-moderation.js"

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
