import type { Pool } from "pg"
import { describe, expect, it, vi } from "vitest"
import {
	type ClaimedMessage,
	isEligibleForAutoDelete,
	type LlmGateway,
	type LlmRequest,
	ModerationWorker,
	NICKNAME_SYSTEM_PROMPT,
	type ParseBatchResult,
} from "../src/plugins/ai-moderation/index.js"

function message(id = "m1", nickname = "Budi"): ClaimedMessage {
	return {
		id,
		guildId: "g1",
		channelId: "c1",
		threadId: null,
		authorId: "u1",
		username: "budi",
		content: "Pesan biasa.",
		createdAt: Date.now(),
		attempts: 1,
		hasMedia: false,
		metadata: JSON.stringify({
			author: { username: "budi" },
			member: { nickname, roles: [] },
		}),
	}
}

function harness() {
	const rows = new Map<
		string,
		{ member_key: string; fingerprint: string; verdict: unknown }
	>()
	const query = vi.fn(async (sql: string, params: unknown[] = []) => {
		if (sql.includes("SELECT member_key")) {
			const keys = params[0] as string[]
			return {
				rows: keys.flatMap((key) => (rows.has(key) ? [rows.get(key)] : [])),
			}
		}
		if (sql.includes("INSERT INTO nickname_analysis_cache")) {
			const [key, fingerprint, verdict] = params as [string, string, string]
			rows.set(key, {
				member_key: key,
				fingerprint,
				verdict: JSON.parse(verdict),
			})
		}
		return { rows: [] }
	})
	const complete = vi.fn(async (req: LlmRequest) =>
		JSON.stringify({
			results: [...req.user.matchAll(/<nickname message_id="([^"]+)"/g)].map(
				(match) => ({
					message_id: match[1],
					status: req.user.includes("kasar") ? "deleted" : "clean",
					flags: req.user.includes("kasar") ? ["offensive_nickname"] : [],
					categories: req.user.includes("kasar") ? ["offensive_nickname"] : [],
					confidence: 0.95,
					score: 0.6,
					analysis: "Deskripsi nama.",
					evidence: [],
				}),
			),
		}),
	)
	const gateway: LlmGateway = { complete, modelLabel: "test-model" }
	const worker = () =>
		new ModerationWorker({ query } as unknown as Pool, gateway, {
			contextWindow: 0,
		})
	return { rows, query, complete, gateway, worker }
}
function names(worker: ModerationWorker, messages: ClaimedMessage[]) {
	return (
		worker as unknown as {
			analyzeNicknames(messages: ClaimedMessage[]): Promise<ParseBatchResult>
		}
	).analyzeNicknames(messages)
}

describe("nickname judgement cache", () => {
	it.each(["Budi", "nama kasar"])(
		"reuses %s judgement across messages and restarts with current message ids",
		async (nickname) => {
			const h = harness()
			const worker = h.worker()
			const first = await names(worker, [message("first", nickname)])
			const second = await names(worker, [
				{
					...message("second", nickname),
					content: "Pesan berubah",
					channelId: "other",
				},
			])
			const restarted = await names(h.worker(), [
				message("after-restart", nickname),
			])
			expect(h.complete).toHaveBeenCalledTimes(1)
			expect(h.rows.size).toBe(1)
			expect(second.verdicts[0]).toEqual({
				...first.verdicts[0],
				messageId: "second",
			})
			expect(restarted.verdicts[0]).toEqual({
				...first.verdicts[0],
				messageId: "after-restart",
			})
		},
	)

	it("checks again only when judged name fields change", async () => {
		const h = harness(),
			worker = h.worker()
		await names(worker, [message()])
		await names(worker, [message("m2", "Nama baru")])
		await names(worker, [message("m3", "Nama baru")])
		expect(h.complete).toHaveBeenCalledTimes(2)
		expect(h.rows.size).toBe(1)
		const changedAccount = message("m4", "Nama baru")
		changedAccount.metadata = JSON.stringify({
			author: { username: "new_username" },
			member: { nickname: "Nama baru" },
		})
		await names(worker, [changedAccount])
		expect(h.complete).toHaveBeenCalledTimes(3)
	})

	it("deduplicates a member's unchanged name inside a batch and fans out results", async () => {
		const h = harness()
		const result = await names(h.worker(), [
			message("a"),
			message("b"),
			message("c"),
		])
		expect(h.complete.mock.calls[0][0].user.match(/<nickname /g)).toHaveLength(
			1,
		)
		expect(result.verdicts.map((v) => v.messageId)).toEqual(["a", "b", "c"])
	})

	it("keeps different members and guilds separate", async () => {
		const h = harness(),
			worker = h.worker()
		await names(worker, [message()])
		await names(worker, [{ ...message("m2"), guildId: "g2" }])
		await names(worker, [{ ...message("m3"), authorId: "u2" }])
		expect(h.complete).toHaveBeenCalledTimes(3)
		expect(h.rows.size).toBe(3)
	})

	it("invalidates the stored judgement when the model changes", async () => {
		const h = harness()
		await names(h.worker(), [message()])
		const gateway = { ...h.gateway, modelLabel: "new-model" }
		await names(
			new ModerationWorker({ query: h.query } as unknown as Pool, gateway),
			[message("new")],
		)
		expect(h.complete).toHaveBeenCalledTimes(2)
	})

	it.each([
		'{"results":[]}',
		'{"results":[{"message_id":"m1","status":"bogus"}]}',
	])("does not cache missing or invalid results", async (raw) => {
		const h = harness(),
			worker = h.worker()
		h.complete.mockResolvedValueOnce(raw)
		await names(worker, [message()])
		await names(worker, [message()])
		expect(h.complete).toHaveBeenCalledTimes(2)
		expect(h.rows.size).toBe(1)
	})

	it("fans out missing ids to every message with the same unchecked name", async () => {
		const h = harness()
		h.complete.mockResolvedValueOnce('{"results":[]}')
		const result = await names(h.worker(), [message("a"), message("b")])
		expect(result.missing).toEqual(["a", "b"])
		expect(result.verdicts).toEqual([])
	})
})

describe("administrator nickname exemption", () => {
	it.each([
		"1504423881849442354",
		"1265133714829086801",
		"1206223343905148959",
		"ADMINISTRATOR",
	])(
		"skips %s before cache/model access and still judges message content",
		async (role) => {
			const h = harness()
			const m = message("m1", "nama kasar")
			m.metadata = JSON.stringify({
				member: {
					nickname: "nama kasar",
					roles: role === "ADMINISTRATOR" ? [] : [{ id: role }],
					permissions: role === "ADMINISTRATOR" ? [role] : [],
				},
			})
			h.complete.mockImplementation(async (req) => {
				expect(req.system).not.toBe(NICKNAME_SYSTEM_PROMPT)
				return JSON.stringify({
					results: [
						{
							message_id: "m1",
							status: "deleted",
							flags: ["nsfw"],
							categories: ["nsfw"],
							confidence: 0.99,
							score: 0.8,
							analysis: "Pelanggaran isi pesan.",
						},
					],
				})
			})
			const worker = h.worker()
			const result = await (
				worker as unknown as {
					analyze(
						messages: ClaimedMessage[],
					): Promise<{ result: ParseBatchResult }>
				}
			).analyze([m])
			expect(h.complete).toHaveBeenCalledTimes(1)
			expect(h.query).not.toHaveBeenCalled()
			expect(result.result.verdicts[0].categories).toEqual(["nsfw"])
			expect(
				isEligibleForAutoDelete(
					{
						id: m.id,
						guild_id: m.guildId,
						channel_id: m.channelId,
						user_id: m.authorId,
						content: m.content,
						metadata: m.metadata,
					},
					result.result.verdicts[0],
				),
			).toBe(true)
		},
	)

	it("does not reuse exemption after the administrator role is removed", async () => {
		const h = harness(),
			worker = h.worker(),
			admin = message()
		admin.metadata = JSON.stringify({
			member: { nickname: "Budi", roles: [{ id: "1265133714829086801" }] },
		})
		await names(worker, [admin])
		await names(worker, [message("normal")])
		expect(h.complete).toHaveBeenCalledTimes(1)
	})
})
