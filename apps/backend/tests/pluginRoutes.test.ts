import { createRouterClient } from "@orpc/server"
import { describe, expect, it, vi } from "vitest"
import type { UseCases } from "../src/app/composition.js"
import { createHttpApp } from "../src/app/http/app.js"
import { buildRouter } from "../src/app/orpc/router.js"
import { config } from "../src/core/config/index.js"
import { PROCEDURE_GUARD } from "../src/core/orpc/mutation-guard.js"
import { createPluginServices } from "../src/core/plugins.js"
import { rpcPlugins } from "../src/plugins/index.js"

function fixture(headers = new Headers()) {
	const services = {
		dashboard: { getLeaderboards: vi.fn(async () => ["leaderboard"]) },
		messages: {
			getReviewMessages: vi.fn(async () => ({
				results: ["review"],
				nextCursor: "next-review",
			})),
			getRecentEdits: vi.fn(async () => ({
				results: ["edit"],
				nextCursor: "next-edit",
			})),
		},
		moderation: { getTrends: vi.fn(async () => ["trend"]) },
		chatbot: {
			clearChatHistory: vi.fn(async () => {}),
			getChatHistory: vi.fn(async () => []),
		},
		memory: {
			recall: {
				isEnabled: false,
				similarToMessage: vi.fn(async () => ({
					entries: [],
					used: false,
				})),
				search: vi.fn(async () => ({ entries: [], used: false })),
			},
			client: { stats: vi.fn(async () => null) },
			writeEnabled: false,
		},
		uiState: { updateState: vi.fn(async (state: unknown) => state) },
	}
	const useCases = services as unknown as UseCases
	return {
		services,
		useCases,
		client: createRouterClient(buildRouter(useCases), { context: { headers } }),
	}
}

describe("feature plugin composition", () => {
	it("constructs feature services without opening a database connection", () => {
		const db = new Proxy(
			{},
			{
				get: () => {
					throw new Error("Database accessed during construction")
				},
			},
		)
		const services = createPluginServices(rpcPlugins, {
			db: db as Parameters<typeof createPluginServices>[1]["db"],
			config,
		})
		expect(Object.keys(services)).toEqual(Object.keys(rpcPlugins))
	})

	it("preserves every public RPC namespace and procedure", () => {
		const router = buildRouter(fixture().useCases)
		const surface = Object.fromEntries(
			Object.entries(router).map(([name, procedures]) => [
				name,
				Object.keys(procedures).sort(),
			]),
		)
		expect(surface).toEqual({
			dashboard: [
				"activity",
				"insights",
				"leaderboards",
				"reactions",
				"reactors",
				"stats",
			],
			messages: [
				"attachmentsByChannel",
				"byChannel",
				"detail",
				"editHistory",
				"guilds",
				"images",
				"list",
				"review",
				"textChannels",
			],
			moderation: [
				"actions",
				"byCategory",
				"byHour",
				"coverage",
				"stats",
				"topChannels",
				"topDomains",
				"trends",
			],
			chatbot: ["chat", "clearHistory", "history"],
			config: ["get"],
			memory: ["similar", "status"],
			uiState: ["get", "update"],
		})
	})

	it("preserves input defaults, coercion, and validation before dispatch", async () => {
		const { client, services } = fixture()
		await expect(client.dashboard.leaderboards({})).resolves.toEqual([
			"leaderboard",
		])
		expect(services.dashboard.getLeaderboards).toHaveBeenLastCalledWith(8)
		await expect(
			client.moderation.trends({ days: "7" as unknown as number }),
		).resolves.toEqual(["trend"])
		expect(services.moderation.getTrends).toHaveBeenLastCalledWith(7)
		await expect(client.moderation.trends({ days: 366 })).rejects.toThrow()
		expect(services.moderation.getTrends).toHaveBeenCalledTimes(1)
	})

	it("preserves the distinct review and edit pagination response contracts", async () => {
		const { client, services } = fixture()
		// Both paged procedures name the resume token `nextCursor`. `review` used
		// to ship it as `cursor`, which the frontend's mirror copied verbatim
		// while its paging hook read `nextCursor` — so page two was unreachable
		// and no gate could see the mismatch.
		await expect(
			client.messages.review({ channelId: "channel", cursor: "review-start" }),
		).resolves.toEqual({
			results: ["review"],
			limit: 20,
			nextCursor: "next-review",
		})
		expect(services.messages.getReviewMessages).toHaveBeenCalledWith(
			"channel",
			20,
			"review-start",
		)
		await expect(
			client.messages.editHistory({
				channelId: "channel",
				cursor: "edit-start",
			}),
		).resolves.toEqual({
			results: ["edit"],
			nextCursor: "next-edit",
		})
		expect(services.messages.getRecentEdits).toHaveBeenCalledWith(
			50,
			"channel",
			"edit-start",
		)
	})

	it("guards privileged writes and clears the selected chatbot actor history", async () => {
		const { client, services } = fixture()
		await expect(client.uiState.update({ theme: "dark" })).rejects.toThrow()
		await expect(
			client.chatbot.clearHistory({
				userId: "b73f7d7c-7e5e-4cc3-a46f-a534d7f422ae",
			}),
		).resolves.toEqual({ ok: true })
		expect(services.uiState.updateState).not.toHaveBeenCalled()
		expect(services.chatbot.clearChatHistory).toHaveBeenCalledWith(
			"b73f7d7c-7e5e-4cc3-a46f-a534d7f422ae",
		)

		const authorized = fixture(
			new Headers({ "x-mutation-token": config.MUTATION_TOKEN }),
		)
		await expect(
			authorized.client.uiState.update({ theme: "dark" }),
		).resolves.toEqual({ theme: "dark" })
	})

	it("requires a per-browser chatbot actor and never falls back to shared history", async () => {
		const { client } = fixture()
		await expect(
			client.chatbot.history({ userId: "not-an-actor" }),
		).rejects.toThrow()
		await expect(client.chatbot.history({} as never)).rejects.toThrow()
		await expect(client.chatbot.clearHistory({} as never)).rejects.toThrow()
		await expect(
			client.chatbot.chat({ message: "hi" } as never),
		).rejects.toThrow()
	})

	it("serves feature procedures through the existing HTTP RPC path", async () => {
		const { useCases, services } = fixture()
		const response = await createHttpApp(useCases).request(
			"/trpc/dashboard/leaderboards",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ json: { limit: 4 } }),
			},
		)
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ json: ["leaderboard"] })
		expect(services.dashboard.getLeaderboards).toHaveBeenCalledWith(4)
	})
})

describe("browser-facing write surface", () => {
	it("marks guarded procedures so the typed browser client can exclude them", () => {
		// The browser cannot hold `MUTATION_TOKEN`, so `uiState.update` can only
		// ever be rejected from the SPA. `api-types.ts` maps a marked procedure to
		// `never`, which turns "the UI called a write it cannot authenticate" into
		// a compile error.
		//
		// The marker lives on the middleware, because that is what oRPC keeps in
		// the procedure's `~orpc` definition — `os.use` stores
		// `decorateMiddleware(guard)`, and decoration wraps the function instead of
		// copying properties onto it. Asserted here so the type-level mapping can
		// never silently degrade to "nothing is guarded".
		const router = buildRouter(fixture().useCases) as unknown as {
			uiState: {
				get: { "~orpc": { middlewares: unknown[] } }
				update: { "~orpc": { middlewares: unknown[] } }
			}
		}
		const marked = (procedure: { "~orpc": { middlewares: unknown[] } }) =>
			procedure["~orpc"].middlewares.some(
				(m) => (m as Record<string, unknown>)[PROCEDURE_GUARD] === true,
			)

		expect(marked(router.uiState.update)).toBe(true)
		expect(marked(router.uiState.get)).toBe(false)
	})
})
