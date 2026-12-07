import type { Pool } from "pg"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	type ClaimedMessage,
	isEligibleForAutoDelete,
	isNameImplicated,
	isNicknameOnlyViolation,
	isRetryableEnforcementError,
	type LlmGateway,
	type LlmRequest,
	MEDIA_RULES,
	ModerationWorker,
	NICKNAME_SYSTEM_PROMPT,
	nextAutoDeleteState,
	type ParseBatchResult,
} from "../src/plugins/ai-moderation/index.js"

const base: ClaimedMessage = {
	id: "m1",
	guildId: "g",
	channelId: "c",
	authorId: "u",
	threadId: null,
	username: "user",
	content: "[Attachment: photo.png]",
	createdAt: Date.now(),
	attempts: 1,
	hasMedia: true,
	metadata: null,
}
function attachment(url: string, type = "image/png") {
	return {
		message_id: "m1",
		discord_url: url,
		type,
		filename: url.split("/").pop(),
		size: 42,
	}
}
function harness(
	attachments: ReturnType<typeof attachment>[],
	vision: LlmGateway,
) {
	const requests: LlmRequest[] = []
	const query = vi.fn(async (sql: string) => ({
		rows: sql.includes("FROM attachments") ? attachments : [],
	}))
	const llm: LlmGateway = {
		complete: async (req) => {
			if (req.system === NICKNAME_SYSTEM_PROMPT)
				return JSON.stringify({
					results: [
						{
							message_id: "m1",
							status: "clean",
							categories: [],
							flags: [],
							confidence: 0.9,
							score: 0,
							analysis: "Nama biasa.",
						},
					],
				})
			requests.push(req)
			return JSON.stringify({
				results: [
					{
						message_id: "m1",
						status: "deleted",
						flags: ["nsfw"],
						categories: ["nsfw"],
						confidence: 0.99,
						score: 0.8,
						analysis:
							"Konten seksual terlihat pada lampiran yang berhasil dibaca.",
					},
				],
			})
		},
	}
	const worker = new ModerationWorker(
		{ query } as unknown as Pool,
		llm,
		{ contextWindow: 0 },
		vision,
	)
	return { worker, requests, query }
}
async function analyze(worker: ModerationWorker, messages = [base]) {
	// Drive the actual prompt assembly and parser without paid model calls.
	return (
		worker as unknown as {
			analyze(messages: ClaimedMessage[]): Promise<{ result: ParseBatchResult }>
		}
	).analyze(messages)
}
afterEach(() => vi.useRealTimers())

describe("media coverage in the real moderation request", () => {
	it("retains a failed image marker alongside a readable image and allows its evidence", async () => {
		vi.useFakeTimers()
		const { worker, requests } = harness(
			[attachment("https://test/a.png"), attachment("https://test/b.png")],
			{
				complete: async (req) => {
					if (req.images?.[0].url.endsWith("b.png"))
						throw new Error("download failed")
					return '["Aktivitas seksual terlihat."]'
				},
			},
		)
		const pending = analyze(worker)
		await vi.advanceTimersByTimeAsync(800)
		const { result } = await pending
		expect(requests[0].user).toContain('index="2" unavailable="true"')
		expect(requests[0].user).toContain("Aktivitas seksual terlihat.")
		expect(result.verdicts[0].flags).toEqual(
			expect.arrayContaining(["media_unavailable", "media_partial"]),
		)
		expect(
			isEligibleForAutoDelete(
				{
					id: "m1",
					guild_id: "g",
					channel_id: "c",
					user_id: "u",
					content: base.content,
				},
				{
					status: "deleted",
					confidence: 0.99,
					flags: result.verdicts[0].flags,
					categories: ["nsfw"],
				},
			),
		).toBe(true)
	})

	it("marks unsupported video without claiming frame analysis or calling vision", async () => {
		const complete = vi.fn(async () => '["Invented frame"]')
		const { worker, requests } = harness(
			[attachment("https://test/movie.mp4", "video/mp4")],
			{ complete },
		)
		const { result } = await analyze(worker)
		expect(complete).not.toHaveBeenCalled()
		expect(requests[0].user).toContain('<media_analysis unavailable="true">')
		expect(requests[0].user).toContain("belum dianalisis")
		expect(MEDIA_RULES).not.toContain("sudah dianalisis frame-by-frame")
		expect(result.verdicts[0].flags).toContain("media_unavailable")
		expect(result.verdicts[0].flags).not.toContain("media_partial")
		expect(
			isEligibleForAutoDelete(
				{
					id: "m1",
					guild_id: "g",
					channel_id: "c",
					user_id: "u",
					content: "[Attachment: movie.mp4]",
				},
				{
					status: "deleted",
					confidence: 0.99,
					flags: result.verdicts[0].flags,
					categories: ["nsfw"],
				},
			),
		).toBe(false)
	})

	it("marks a video separately even when another image was successfully described", async () => {
		const { worker, requests } = harness(
			[
				attachment("https://test/a.png"),
				attachment("https://test/movie.mp4", "video/mp4"),
			],
			{
				complete: async () => '["Foto bunga."]',
			},
		)
		const { result } = await analyze(worker)
		expect(requests[0].user).toContain("Foto bunga.")
		expect(requests[0].user).toContain(
			'index="unsupported-1" unavailable="true"',
		)
		expect(result.verdicts[0].flags).toContain("media_partial")
	})
})

describe("enforcement failure transitions", () => {
	it.each([
		{ status: 429 },
		{ status: 503 },
		{ code: "ETIMEDOUT" },
		{ code: "ECONNRESET" },
	])("retries transient errors %j and caps them", (error) => {
		const result = {
			deleted: false,
			skipped: false,
			reason: "error",
			retryable: isRetryableEnforcementError(error),
		}
		expect(result.retryable).toBe(true)
		expect(nextAutoDeleteState(result, 1, 5)).toBe("pending")
		expect(nextAutoDeleteState(result, 5, 5)).toBe("failed")
	})
	it.each([{ code: 50013 }, { status: 403 }, { status: 400 }])(
		"marks permanent errors failed instead of done %j",
		(error) => {
			expect(
				nextAutoDeleteState(
					{
						deleted: false,
						skipped: false,
						reason: "error",
						retryable: isRetryableEnforcementError(error),
					},
					1,
					5,
				),
			).toBe("failed")
		},
	)
	it("finishes confirmed deletions and intentional skips", () => {
		expect(
			nextAutoDeleteState(
				{ deleted: true, skipped: false, reason: "deleted" },
				1,
				5,
			),
		).toBe("done")
		expect(
			nextAutoDeleteState(
				{ deleted: false, skipped: true, reason: "not_eligible" },
				1,
				5,
			),
		).toBe("done")
	})
})

describe("separate message and nickname analysis", () => {
	const message: ClaimedMessage = {
		...base,
		content: "Isi pesan unik.",
		hasMedia: false,
		metadata: JSON.stringify({
			author: { username: "account_unique", globalName: "Global Unique" },
			member: { nickname: "adit cuking" },
		}),
	}
	const input = {
		id: "m1",
		guild_id: "g",
		channel_id: "c",
		user_id: "u",
		content: message.content,
		metadata: message.metadata,
	}
	function setup(
		messageDeleted: boolean,
		nicknameDeleted: boolean,
		nicknameRaw?: string,
	) {
		const requests: LlmRequest[] = []
		const gateway: LlmGateway = {
			complete: async (req) => {
				requests.push(req)
				const name = req.system === NICKNAME_SYSTEM_PROMPT
				if (name && nicknameRaw !== undefined) return nicknameRaw
				const deleted = name ? nicknameDeleted : messageDeleted
				const category = name ? "offensive_nickname" : "nsfw"
				return JSON.stringify({
					results: [
						{
							message_id: "m1",
							status: deleted ? "deleted" : "clean",
							categories: deleted ? [category] : [],
							flags: deleted ? [category] : [],
							reason: deleted ? "Melanggar aturan." : undefined,
							confidence: name ? 0.99 : 0.85,
							score: deleted ? 0.7 : 0,
							analysis: name ? "Deskripsi nama." : "Deskripsi pesan.",
							evidence: deleted
								? [name ? "adit cuking" : "Isi pesan unik."]
								: [],
						},
					],
				})
			},
		}
		const pool = { query: vi.fn(async () => ({ rows: [] })) } as unknown as Pool
		return {
			worker: new ModerationWorker(pool, gateway, { contextWindow: 0 }),
			requests,
		}
	}

	it.each([
		[false, false, "clean"],
		[false, true, "reset_nickname"],
		[true, false, "delete_message"],
		[true, true, "delete_message"],
	] as const)(
		"message violation=%s, nickname violation=%s => %s",
		async (bodyDeleted, nameDeleted, action) => {
			const { worker, requests } = setup(bodyDeleted, nameDeleted)
			const { result } = await analyze(worker, [message])
			const verdict = result.verdicts[0]
			expect(verdict.action).toBe(action)
			expect(isNicknameOnlyViolation(input, verdict)).toBe(
				nameDeleted && !bodyDeleted,
			)
			expect(isNameImplicated(input, verdict)).toBe(nameDeleted)
			expect(isEligibleForAutoDelete(input, verdict)).toBe(bodyDeleted)
			if (bodyDeleted) {
				expect(verdict.confidence).toBe(0.85)
				expect(verdict.evidence).toEqual(["Isi pesan unik."])
			}
			const names = requests.find((r) => r.system === NICKNAME_SYSTEM_PROMPT)!
			const body = requests.find((r) => r.system !== NICKNAME_SYSTEM_PROMPT)!
			for (const name of ["adit cuking", "account_unique", "Global Unique"]) {
				expect(names.user).toContain(name)
				expect(body.user).not.toContain(name)
			}
			expect(names.user).not.toContain(message.content)
			expect(names.user).not.toContain("<media_analysis>")
			expect(names.user).not.toContain("<conversation_history>")
			expect(body.user).toContain('author="u"')
			expect(body.user).toContain(message.content)
		},
	)

	it("does not bless a message when nickname results are missing", async () => {
		const { worker } = setup(false, false, '{"results":[]}')
		const { result } = await analyze(worker, [message])
		expect(result.verdicts).toEqual([])
		expect(result.missing).toContain("m1")
	})

	it("does not enforce a partial result when nickname parsing fails", async () => {
		const { worker } = setup(
			true,
			false,
			JSON.stringify({ results: [{ message_id: "m1", status: "bogus" }] }),
		)
		const { result } = await analyze(worker, [message])
		expect(result.verdicts.every((v) => v.status === "error")).toBe(true)
		expect(result.verdicts.some((v) => v.action === "delete_message")).toBe(
			false,
		)
	})
})
