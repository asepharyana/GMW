import type { Pool } from "pg"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
	type ClaimedMessage,
	isEligibleForAutoDelete,
	isRetryableEnforcementError,
	type LlmGateway,
	type LlmRequest,
	MEDIA_RULES,
	ModerationWorker,
	nextAutoDeleteState,
} from "../src/plugins/ai-moderation.js"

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
			analyze(
				messages: ClaimedMessage[],
			): Promise<{ result: { verdicts: Array<{ flags: string[] }> } }>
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
