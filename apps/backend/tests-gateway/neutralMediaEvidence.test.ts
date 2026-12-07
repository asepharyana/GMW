/**
 * A filename is not evidence, and a neutral description is not a violation.
 *
 * Production: `[Attachment: jinggg.gif]` — a chibi anime maid with a hand
 * poking both cheeks into a `:3` — came back `deleted` / `nsfw` at confidence
 * 0.9, with the analysis "GIF menampilkan ilustrasi karakter anime berpakaian
 * maid dengan tangan seseorang menyentuh bagian bawah gambar, yang menyiratkan
 * konten seksual" and evidence `["jinggg.gif"]`.
 *
 * Two separate defects produced one deletion:
 *
 *   1. The MODERATOR turned a neutral vision description ("a hand touching the
 *      lower part of the image") into a sexual reading with the word
 *      "menyiratkan". The description named no nudity and no sexual act.
 *   2. The only thing it cited as evidence was the ATTACHMENT FILENAME. A
 *      filename is user-chosen text unrelated to the pixels; a verdict resting
 *      on it alone rests on nothing.
 *
 * Both are pinned here, because fixing either alone still deletes the message.
 */

import { describe, expect, test } from "vitest"
import {
	attachmentNamesFromBody,
	buildSystemPrompt,
	clearPromptCache,
	isEligibleForAutoDelete,
	LINK_RULES,
	MEDIA_RULES,
	mediaEvidenceIsOnlyFilenames,
} from "../src/plugins/ai-moderation/index.js"

function flatten(text: string): string {
	return text.replace(/\s+/g, " ")
}

const msg = (over: Record<string, unknown> = {}) => ({
	id: "1579289405984866314",
	guild_id: "g",
	channel_id: "c",
	thread_id: null,
	user_id: "u",
	username: "usawagi_77425",
	content: "[Attachment: jinggg.gif]",
	created_at: String(Date.now()),
	metadata: null,
	deleted_at: null,
	...over,
})

const verdict = (over: Record<string, unknown> = {}) => ({
	message_id: "1579289405984866314",
	status: "deleted",
	reason: "Konten seksual dalam media (GIF)",
	confidence: 0.9,
	score: 0.85,
	categories: ["nsfw"],
	flags: [] as string[],
	analysis:
		"GIF menampilkan ilustrasi karakter anime berpakaian maid dengan tangan seseorang menyentuh bagian bawah gambar, yang menyiratkan konten seksual.",
	evidence: ["jinggg.gif"],
	created_at: String(Date.now()),
	...over,
})

describe("a filename alone cannot authorise a deletion", () => {
	test("the exact production row is rejected", () => {
		// The real verdict, the real evidence, the real body.
		expect(
			isEligibleForAutoDelete(msg(), verdict({ evidence: ["jinggg.gif"] })),
		).toBe(false)
	})

	test("the predicate itself names the case", () => {
		expect(mediaEvidenceIsOnlyFilenames(msg(), verdict())).toBe(true)
	})

	test("a stem citation is still a filename citation", () => {
		// The model cited "Allison_Burgers" for Allison_Burgers_-_httpst.co….gif.
		expect(
			mediaEvidenceIsOnlyFilenames(
				msg({
					content: "[Attachment: Allison_Burgers_-_httpst.coySIHdbixEc.gif]",
				}),
				verdict({ evidence: ["Allison_Burgers"] }),
			),
		).toBe(true)
	})

	test("real quoted evidence beside the filename still deletes", () => {
		// The gate must not become "media is never moderated". Text the model
		// actually READ is independent evidence.
		expect(
			mediaEvidenceIsOnlyFilenames(
				msg({ content: "[Attachment: a.png]" }),
				verdict({ evidence: ["a.png", "PECINTA SUSU PRIA"] }),
			),
		).toBe(false)
	})

	test("a body with real text is never spared by this gate", () => {
		expect(
			mediaEvidenceIsOnlyFilenames(
				msg({ content: "nih gambar [Attachment: a.png]" }),
				verdict({ evidence: ["a.png"] }),
			),
		).toBe(false)
	})

	test("no evidence at all does not fire (another gate owns that)", () => {
		expect(mediaEvidenceIsOnlyFilenames(msg(), verdict({ evidence: [] }))).toBe(
			false,
		)
	})
})

describe("attachmentNamesFromBody", () => {
	test("reads every placeholder, lowercased", () => {
		const names = attachmentNamesFromBody(
			"[Attachment: A.PNG] and [Attachment: b.gif]",
		)
		expect([...names].sort()).toEqual(["a.png", "b.gif"])
	})

	test("empty content yields nothing", () => {
		expect(attachmentNamesFromBody("").size).toBe(0)
		expect(attachmentNamesFromBody("just text").size).toBe(0)
	})
})

describe("the prompt forbids inventing a sexual reading", () => {
	test("MEDIA_RULES names the hedging words as banned", () => {
		const rules = flatten(MEDIA_RULES)
		// The exact words production used to turn a neutral description into a
		// violation. They must be named, or the model has no reason to stop.
		expect(rules).toContain("menyiratkan")
		expect(rules).toContain("bernuansa")
		expect(rules).toContain("sugestif")
		expect(rules).toContain("mengarang bukti")
	})

	test("MEDIA_RULES says a neutral description is not nsfw", () => {
		const rules = flatten(MEDIA_RULES)
		expect(rules).toContain("Deskripsi netral BUKAN pelanggaran")
		expect(rules).toContain("TIDAK ADA bukti nsfw")
	})

	test("MEDIA_RULES says the filename is not content", () => {
		const rules = flatten(MEDIA_RULES)
		expect(rules).toContain("Nama file BUKAN isi media")
		expect(rules).toContain("jinggg.gif")
	})

	test("LINK_RULES no longer treats a body part as a sexual keyword", () => {
		const rules = flatten(LINK_RULES)
		// The old text listed "bagian tubuh" as NSFW-triggering, which is what
		// let "tangan" read as sexual.
		expect(rules).toContain("Menyebut BAGIAN TUBUH saja BUKAN kata seksual")
		expect(rules).toContain("NAMA FILE lampiran BUKAN bukti isi")
	})

	test("the built mixed prompt carries both fixes", () => {
		clearPromptCache()
		const prompt = flatten(buildSystemPrompt({ mode: "mixed" }))
		expect(prompt).toContain("Nama file BUKAN isi media")
		expect(prompt).toContain("Menyebut BAGIAN TUBUH saja BUKAN kata seksual")
	})
})
