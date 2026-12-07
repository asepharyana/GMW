/**
 * The document builder is where a silent failure lives: a document with
 * `facts: []` imports "successfully" and is never recallable. These tests pin
 * the shapes that make it recallable, and the two invariants that are invisible
 * from the import response.
 */

import { strFromU8, unzipSync } from "fflate"
import { describe, expect, it } from "vitest"
import {
	buildArchive,
	buildVerdictDocument,
	countFacts,
	redactSecrets,
	truncateEscaped,
	type VerdictMemoryInput,
} from "../src/plugins/memory/writer.js"

const base: VerdictMemoryInput = {
	messageId: "1122334455667788",
	guildId: "1206212469148749834",
	channelId: "1206217214274048050",
	username: "kianakun",
	createdAt: 1796632688389,
	status: "deleted",
	flags: ["spam", "analysis_separated"],
	categories: ["spam"],
	reason: "Promosi jual beli akun Discord",
	analysis: "Pesan menawarkan jual akun.",
	action: "delete_message",
	score: 0.5,
	confidence: 0.9,
	policyVersion: "gmw-v2",
	content: "wts akun discord tama gesek lantai",
	metadata: JSON.stringify({
		channel: { channelName: "「💬」general" },
		author: { displayName: "Kiana" },
	}),
}

describe("buildVerdictDocument", () => {
	it("emits one fact per judgement, with a causal link from the action", () => {
		const { document } = buildVerdictDocument(base)
		const facts = document.facts as Array<Record<string, unknown>>
		expect(facts).toHaveLength(2)
		expect(facts[0]?.fact_type).toBe("world")
		expect(facts[1]?.fact_type).toBe("experience")
		expect(facts[1]?.causal_relations).toEqual([
			{ relation_type: "caused_by", target_fact_index: 0 },
		])
	})

	it("carries a stable document id derived from the message", () => {
		expect(buildVerdictDocument(base).id).toBe("gmw:verdict:1122334455667788")
	})

	it("keeps original_text identical to the chunk it cites", () => {
		const { document } = buildVerdictDocument(base)
		const chunks = document.chunks as Array<{ chunk_text: string }>
		expect(chunks[0]?.chunk_text).toBe(document.original_text)
	})

	it("coerces every metadata value to a string", () => {
		// A boolean or a number here is a 400 from the bank, not a warning.
		const { document } = buildVerdictDocument(base)
		const facts = document.facts as Array<{
			metadata: Record<string, unknown>
		}>
		for (const fact of facts) {
			for (const value of Object.values(fact.metadata)) {
				expect(typeof value).toBe("string")
			}
		}
	})

	it("writes a clean verdict as a precedent, not as a failure", () => {
		const { document } = buildVerdictDocument({
			...base,
			status: "clean",
			// The live data: a clean verdict has NO reason. The rationale is in
			// `analysis`, and losing it would leave the precedent unexplained.
			reason: null,
			analysis: "Pesan menanyakan model AI, wajar dalam percakapan teknis.",
			action: "clean",
			flags: ["analysis_separated"],
			categories: [],
		})
		const text = String(document.original_text)
		expect(text).toContain("dinilai aman")
		expect(text).toContain("wajar dalam percakapan teknis")
		// A clean verdict has no action to record, so it is ONE fact — an
		// "action: clean" fact would be a memory unit that says nothing.
		expect(document.facts as unknown[]).toHaveLength(1)
	})

	it("drops the analysis_separated pipeline marker from the text", () => {
		const { document } = buildVerdictDocument(base)
		expect(String(document.original_text)).not.toContain("analysis_separated")
	})
})

describe("truncateEscaped", () => {
	it("leaves short text untouched", () => {
		expect(truncateEscaped("halo dunia", 100)).toBe("halo dunia")
	})

	it("keeps every piece inside the ESCAPED budget", () => {
		// Quotes and backslashes double when serialised, so a length-based
		// budget overflows exactly on the inputs that matter.
		const text = `${'"\\\t'.repeat(400)}`
		const out = truncateEscaped(text, 200)
		expect(JSON.stringify(out).length - 2).toBeLessThanOrEqual(201)
	})

	it("never ends on a lone surrogate", () => {
		const text = "😀".repeat(200)
		const out = truncateEscaped(text, 50)
		const last = out.charCodeAt(out.length - 2)
		// The char before the ellipsis must not be a high surrogate.
		expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
	})
})

describe("redactSecrets", () => {
	it("strips the credential shapes a Discord message actually carries", () => {
		const dirty =
			"key AKIAIOSFODNN7EXAMPLE token ghp_abcdefghijklmnopqrstuvwxyz0123456789"
		const clean = redactSecrets(dirty)
		expect(clean).not.toContain("AKIAIOSFODNN7EXAMPLE")
		expect(clean).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789")
	})

	it("redacts a pasted password assignment", () => {
		expect(redactSecrets("password=hunter2hunter2")).toContain("[redacted]")
	})

	it("leaves Discord snowflakes alone", () => {
		const snowflake = "1206212469148749834"
		expect(redactSecrets(`id ${snowflake}`)).toContain(snowflake)
	})
})

describe("buildArchive", () => {
	it("produces a manifest and one entry per document", () => {
		const docs = [
			buildVerdictDocument(base),
			buildVerdictDocument({ ...base, messageId: "999" }),
		]
		const archive = buildArchive(docs)
		expect(archive.byteLength).toBeGreaterThan(0)
		// Stored-only ZIP: local file header magic.
		expect(archive[0]).toBe(0x50)
		expect(archive[1]).toBe(0x4b)
		expect(countFacts(docs)).toBe(4)
	})

	it("unpacks to a manifest plus one JSON file per document", () => {
		// The bank's importer reads `manifest.json` at the root and
		// `documents/*.json`; a nested or misnamed path imports nothing and
		// still answers 202.
		const archive = buildArchive([buildVerdictDocument(base)])
		const files = unzipSync(archive)
		expect(Object.keys(files).sort()).toEqual([
			"documents/gmw_verdict_1122334455667788.json",
			"manifest.json",
		])
		const manifest = JSON.parse(strFromU8(files["manifest.json"] as Uint8Array))
		expect(manifest.document_count).toBe(1)
		expect(manifest.archive_type).toBe("documents")
	})
})
