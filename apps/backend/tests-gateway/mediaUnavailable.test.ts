/**
 * An image nobody could read must not come back with a confident verdict.
 *
 * Production: the vision alias `multimodal` had no credentials behind it in
 * 9router, so EVERY image message failed its description with
 * "No credentials are serving multimodal right now". The prompt then carried
 * only "[Attachment: HYynrkBXIAAv7xU.png]" — no <media_analysis> at all — and
 * the model answered "Pesan berupa lampiran gambar tanpa teks; tidak ada
 * indikasi pelanggaran aturan" with confidence 0.85. A verdict about an image
 * it never saw.
 *
 * Two halves, and both are load-bearing:
 *   1. the prompt must SAY the attachment is unreadable, and
 *   2. the rules must forbid claiming the content was checked.
 * A test on either alone passes while the other is missing.
 */

import { expect, test } from "vitest"
import {
	buildSystemPrompt,
	clearPromptCache,
	MEDIA_RULES,
} from "../src/plugins/ai-moderation/index.js"

function flatten(text: string): string {
	return text.replace(/\s+/g, " ")
}

test("the media rules name the unreadable case and forbid a clean-by-default", () => {
	const rules = flatten(MEDIA_RULES)
	expect(rules).toContain("unavailable")
	// The exact sentence production produced. It must be named as forbidden, or
	// the model has no reason to stop writing it.
	expect(rules).toContain("tidak ada indikasi pelanggaran")
	expect(rules).toContain("media_unavailable")
	// And it must still forbid deleting on unreadable evidence.
	expect(rules).toContain("JANGAN hapus")
})

test("the rules still require judging media that WAS described", () => {
	const rules = flatten(MEDIA_RULES)
	// The unreadable branch must not become a blanket "images are safe".
	expect(rules).toContain("Jangan otomatis clean")
})

test("the built prompt in mixed mode carries the media rules", () => {
	clearPromptCache()
	const mixed = flatten(buildSystemPrompt({ mode: "mixed" }))
	expect(mixed).toContain("ANALISIS MEDIA")
	expect(mixed).toContain("media_unavailable")
	// And the text-only prompt must NOT, or the rule describes a block that
	// is absent from the prompt.
	const textOnly = flatten(buildSystemPrompt({ mode: "text" }))
	expect(textOnly).not.toContain("ANALISIS MEDIA")
})

test("the media block is a named element, not a bare line", () => {
	// The prompt renders `<media_analysis>`, and the rule refers to it by that
	// name. If either drifts the model reads a rule about a tag it never sees.
	const rules = flatten(MEDIA_RULES)
	expect(rules).toContain("media_analysis")
})
