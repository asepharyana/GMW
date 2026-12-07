import type { Pool } from "pg"
import { describe, expect, it } from "vitest"
import type { LlmRequest } from "../src/plugins/ai-moderation/index.js"
import {
	DEFAULT_WORKER_CONFIG,
	ModerationWorker,
	NICKNAME_SYSTEM_PROMPT,
} from "../src/plugins/ai-moderation/index.js"

function makeFakePool(
	attachments: Array<{
		message_id: string
		discord_url: string
		filename: string
		size: number
		type: string
	}> = [],
) {
	return {
		connect: async () => ({
			query: async () => ({ rows: [] }),
			release: () => {},
		}),
		query: async (sql: string, _params: unknown[]) => {
			if (sql.includes("FROM attachments")) {
				return { rows: attachments }
			}
			return { rows: [] }
		},
	} as unknown as Pool
}

function makeScriptedGateway(response: string) {
	const g = {
		calls: 0,
		requests: [] as LlmRequest[],
		modelLabel: "test-model",
		async complete(req: LlmRequest) {
			// This fixture scripts/counts message (or vision) calls; names are clean.
			if (req.system === NICKNAME_SYSTEM_PROMPT)
				return JSON.stringify({
					results: [
						...req.user.matchAll(/<nickname message_id="([^"]+)"/g),
					].map((m) => ({
						message_id: m[1],
						status: "clean",
						flags: [],
						categories: [],
						confidence: 0.95,
						score: 0,
						analysis: "Nama biasa.",
					})),
				})
			g.calls += 1
			g.requests.push(req)
			return response
		},
	}
	return g
}

describe("Media deduplication in ModerationWorker", () => {
	it.each([true, false])(
		"handles shared URLs without conflating uploads (shared=%s)",
		async (shared) => {
			// Matching filename and size do not establish image identity.
			const attachments = [
				{
					message_id: "m-ch1",
					discord_url:
						"https://cdn.discordapp.com/attachments/111/222/photo.png?ex=1",
					filename: "photo.png",
					size: 50000,
					type: "image/png",
				},
				{
					message_id: "m-ch2",
					discord_url: shared
						? "https://cdn.discordapp.com/attachments/111/222/photo.png?ex=2"
						: "https://cdn.discordapp.com/attachments/333/444/photo.png?ex=2",
					filename: "photo.png",
					size: 50000,
					type: "image/png",
				},
			]

			const fakePool = makeFakePool(attachments)
			const fakeVision = makeScriptedGateway("Tangkapan layar kasino sabrewin")
			const fakeLlm = makeScriptedGateway(
				JSON.stringify({
					results: ["m-ch1", "m-ch2"].map((id) => ({
						message_id: id,
						status: "deleted",
						action: "delete_message",
						reason: "Promosi kasino kripto sabrewin.com",
						flags: ["gambling"],
						categories: ["gambling"],
						confidence: 0.99,
						score: 0.99,
						analysis: "Pesan menyertakan promosi kasino",
					})),
				}),
			)

			const worker = new ModerationWorker(
				fakePool,
				fakeLlm,
				DEFAULT_WORKER_CONFIG,
				fakeVision,
			)

			// Both messages are processed in the batch
			const messages = [
				{
					id: "m-ch1",
					guildId: "g1",
					channelId: "c1",
					threadId: null,
					authorId: "u-other",
					content: "Join sabrewin bonus!",
					createdAt: "1794460000000",
					attempts: 1,
					username: "sam.",
					metadata: null,
					hasMedia: true,
				},
				{
					id: "m-ch2",
					guildId: "g1",
					channelId: "c2",
					threadId: null,
					authorId: "u-scammer",
					content: "Join sabrewin bonus!",
					createdAt: "1794460001000",
					attempts: 1,
					username: "sam.",
					metadata: null,
					hasMedia: true,
				},
			]

			const { result } = await (worker as any).analyze(messages)

			// Only the same URL can share a vision call.
			expect(fakeVision.calls).toBe(shared ? 1 : 2)

			expect(
				fakeLlm.requests[0].user.match(/Media description:/g),
			).toHaveLength(2)
			expect(fakeLlm.calls).toBe(1)

			// 3. Both messages receive verdicts
			expect(result.verdicts).toHaveLength(2)
			const v1 = result.verdicts.find((v: any) => v.messageId === "m-ch1")
			const v2 = result.verdicts.find((v: any) => v.messageId === "m-ch2")

			expect(v1?.status).toBe("deleted")
			expect(v2?.status).toBe("deleted")
			expect(v1?.categories).toEqual(["gambling"])
			expect(v2?.categories).toEqual(["gambling"])
		},
	)

	it("judges the same image again when another message contains different text", async () => {
		const url = "https://cdn.example.test/shared.png"
		const fakePool = makeFakePool(
			["first", "later"].map((message_id) => ({
				message_id,
				discord_url: url,
				filename: "shared.png",
				size: 10,
				type: "image/png",
			})),
		)
		const vision = makeScriptedGateway('["Foto bunga."]')
		let calls = 0
		const llm = {
			complete: async (req: LlmRequest) => {
				if (req.system === NICKNAME_SYSTEM_PROMPT)
					return JSON.stringify({
						results: [
							...req.user.matchAll(/<nickname message_id="([^"]+)"/g),
						].map((m) => ({
							message_id: m[1],
							status: "clean",
							categories: [],
							flags: [],
							confidence: 0.95,
							score: 0,
							analysis: "Nama biasa.",
						})),
					})
				calls++
				const id = req.user.match(/<message id="([^"]+)"/)?.[1]
				return JSON.stringify({
					results: [
						{
							message_id: id,
							status: calls === 1 ? "deleted" : "clean",
							categories: calls === 1 ? ["harassment"] : [],
							flags: calls === 1 ? ["harassment"] : [],
							confidence: 0.9,
							score: 0.6,
							analysis:
								calls === 1
									? "Hinaan langsung pada pengguna."
									: "Foto bunga di taman.",
						},
					],
				})
			},
		}
		const worker = new ModerationWorker(
			fakePool,
			llm,
			{ contextWindow: 0 },
			vision,
		)
		const base = {
			guildId: "g",
			channelId: "c",
			authorId: "u",
			threadId: null,
			createdAt: Date.now(),
			attempts: 1,
			hasMedia: true,
			metadata: null,
			username: "u",
		}
		await (worker as any).analyze([
			{ ...base, id: "first", content: "dasar goblok lu" },
		])
		const { result } = await (worker as any).analyze([
			{ ...base, id: "later", authorId: "other", content: "Bunga pagi ini" },
		])
		expect(calls).toBe(2)
		expect(vision.calls).toBe(1)
		expect(result.verdicts[0].status).toBe("clean")
	})

	it("keeps identical messages in different channels as separate moderation inputs", async () => {
		const attachments = ["sharing", "no-promo"].map((message_id) => ({
			message_id,
			discord_url: "https://cdn.example.test/community.png",
			filename: "a.png",
			size: 10,
			type: "image/png",
		}))
		const llm = makeScriptedGateway(
			JSON.stringify({
				results: [
					{
						message_id: "sharing",
						status: "clean",
						categories: [],
						analysis: "Tautan komunitas pada kanal berbagi.",
					},
					{
						message_id: "no-promo",
						status: "deleted",
						categories: ["spam"],
						analysis: "Promosi pada kanal tanpa promosi.",
					},
				],
			}),
		)
		const vision = makeScriptedGateway('["Poster komunitas."]')
		const worker = new ModerationWorker(
			makeFakePool(attachments),
			llm,
			{ contextWindow: 0 },
			vision,
		)
		const messages = attachments.map((a) => ({
			id: a.message_id,
			guildId: "g",
			channelId: a.message_id,
			authorId: "same-user",
			content: "Gabung komunitas",
			createdAt: Date.now(),
			attempts: 1,
			hasMedia: true,
			metadata: JSON.stringify({
				channel: {
					name: a.message_id,
					topic:
						a.message_id === "sharing" ? "Berbagi komunitas" : "Tanpa promosi",
				},
			}),
		}))
		const { result } = await (worker as any).analyze(messages)
		expect(llm.requests[0].user).toContain('id="sharing"')
		expect(llm.requests[0].user).toContain('id="no-promo"')
		expect(result.verdicts.map((v: any) => v.status)).toEqual([
			"clean",
			"deleted",
		])
		expect(vision.calls).toBe(1)
	})
})

describe("linked media reaches vision and moderation", () => {
	it.each([
		[
			"https://cdn.discordapp.com/attachments/1206217214274048050/1576608033948311822/twitter_2127037866723496403.gif",
			null,
		],
		[
			"https://example.com/post",
			JSON.stringify({
				embeds: [
					{
						url: "https://example.com/post",
						image: "https://example.com/photo.png",
						fields: [],
					},
				],
			}),
		],
	])("analyzes %s without attachment rows", async (content, metadata) => {
		const llm = makeScriptedGateway(
			JSON.stringify({
				results: [
					{
						message_id: "linked",
						status: "clean",
						categories: [],
						flags: ["link_preview_unavailable"],
						analysis: "Foto bunga.",
					},
				],
			}),
		)
		const vision = makeScriptedGateway('["Foto bunga."]')
		const worker = new ModerationWorker(
			makeFakePool(),
			llm,
			{ contextWindow: 0 },
			vision,
		)
		const { result } = await (worker as any).analyze([
			{
				id: "linked",
				guildId: "g",
				channelId: "c",
				authorId: "u",
				content,
				metadata,
				createdAt: Date.now(),
				attempts: 1,
				hasMedia: false,
			},
		])
		expect(vision.calls).toBe(1)
		expect(vision.requests[0].images).toEqual([
			{ url: metadata ? "https://example.com/photo.png" : content },
		])
		expect(llm.requests[0].user).toContain("Foto bunga.")
		expect(result.verdicts[0].flags).toContain("linked_media_analyzed")
		expect(result.verdicts[0].flags).not.toContain("link_preview_unavailable")
	})
})
