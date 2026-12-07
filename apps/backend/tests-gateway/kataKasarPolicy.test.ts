/**
 * The operator's rule: a hard swear word is a violation EVEN WITHOUT A TARGET.
 *
 * The prompt used to say "kata kasar sebagai reaksi atau umpatan diri sendiri
 * tidak dihukum", and production followed it exactly — a bare "Bangsat" and a
 * bare "Ngentot" came back `clean` with the analysis "umpatan kasar tunggal
 * ... tidak ditujukan kepada pengguna lain". That is a faithful reading of the
 * old rule, so the rule itself had to change: the closed list of hard words is
 * a violation whether or not it is aimed at someone, and the light expressions
 * (anjir, asu, wiji, wkwk) stay clean.
 *
 * A prompt assertion must pin the SENTENCE, not a window — a bounded regex
 * matched a different clause once and passed while the rule was gone.
 */

import { expect, test } from "vitest"
import {
	buildSystemPrompt,
	clearPromptCache,
	EXAMPLES,
	SYSTEM_RULES,
} from "../src/plugins/ai-moderation/index.js"

const HARD_WORDS = [
	"bangsat",
	"ngentot",
	"kontol",
	"memek",
	"anjing",
	"goblok",
	"tolol",
	"jancok",
	"cuking",
]

function flatten(text: string): string {
	return text.replace(/\s+/g, " ")
}

test("the hard-swear rule exists as its own category", () => {
	const rules = flatten(SYSTEM_RULES)
	// The category name is what the parser stores and what the dashboard groups
	// by; a rule with no category is unreachable by enforcement.
	expect(rules).toContain("**kata_kasar**")
	expect(rules).toContain("sasaran BUKAN syarat")
})

test("every hard word the operator named is in the closed list", () => {
	const rules = flatten(SYSTEM_RULES)
	const list = rules.match(/Daftar tertutup: ([^.]+)\./)?.[1] ?? ""
	for (const word of HARD_WORDS) {
		expect(list.toLowerCase()).toContain(word)
	}
})

test("the light expressions stay clean, and are named", () => {
	const rules = flatten(SYSTEM_RULES)
	// Without this half the rule is "any rude word deletes", which is a blunt
	// instrument: "anjir" is a reaction, not an insult.
	const clean =
		rules.match(/TIDAK termasuk \(tetap clean\): ([^.]+)\./)?.[1] ?? ""
	for (const word of ["anjir", "anjay", "asu", "biji", "wkwk"]) {
		expect(clean.toLowerCase()).toContain(word)
	}
})

test("the old exemption is GONE — no rule may say self-swear is unpunished", () => {
	const rules = flatten(SYSTEM_RULES)
	// The exact sentence production obeyed. If it comes back, bare "Bangsat"
	// is clean again and this whole feature is inert.
	expect(rules).not.toContain("umpatan diri sendiri tidak dihukum")
	expect(rules).toContain(
		'"Tidak ditujukan ke orang lain" BUKAN alasan memberi "clean"',
	)
})

test("kata_kasar is not softened by the joke exemption", () => {
	const rules = flatten(SYSTEM_RULES)
	const block =
		rules.match(/## CANDAAAN TIDAK MEMBEBASKAN KATEGORI BERAT(.*?)## /)?.[1] ??
		""
	expect(block).toContain("kata_kasar")
})

test("the nsfw clean list is not silently reused as a keep-clean list", () => {
	const rules = flatten(SYSTEM_RULES)
	// "kontol" and "goblok" sit in the nsfw section's MUST-STAY-CLEAN list,
	// which is correct for nsfw and contradicts kata_kasar unless the section
	// says so. Read that note, not just the word list.
	expect(rules).toContain("TETAP dihukum lewat kategori kata_kasar")
})

test("the worked examples show both directions", () => {
	const examples = flatten(EXAMPLES)
	// A bare hard word with no target is deleted...
	expect(examples).toMatch(
		/<message id="9"[^>]*>bangsat<\/message>\s*OUTPUT: \{"results":\[\{"message_id":"9","status":"deleted"/,
	)
	// ...and a light reaction with no target stays clean.
	expect(examples).toMatch(
		/<message id="7"[^>]*>anjir[^<]*<\/message>\s*OUTPUT: \{"results":\[\{"message_id":"7","status":"clean"/,
	)
})

test("the built prompt carries the rule, not just the exported constant", () => {
	clearPromptCache()
	const prompt = flatten(buildSystemPrompt({ mode: "text" }))
	expect(prompt).toContain("kata_kasar")
	expect(prompt).toContain("sasaran BUKAN syarat")
})
