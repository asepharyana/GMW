import { describe, expect, it, vi } from "vitest"
import {
	buildSummaryPrompt,
	dayBounds,
	type UserDayDigest,
} from "../src/plugins/user-summary/digest.js"
import type { UserSummaryRepository } from "../src/plugins/user-summary/repository.js"
import {
	closedDays,
	summariseDay,
} from "../src/plugins/user-summary/service.js"
import type { SummaryWriter } from "../src/plugins/user-summary/writer.js"

/**
 * These tests exist because the summariser's failure modes are silent: a wrong
 * day boundary writes yesterday's counts under today's date, and a swallowed
 * model error stores an invented sentence that reads exactly like a real one.
 * Neither shows up as an exception in production, so they are pinned here.
 */

function digest(overrides: Partial<UserDayDigest> = {}): UserDayDigest {
	return {
		userId: "u1",
		guildId: "g1",
		day: "2026-12-07",
		username: "asep",
		messageCount: 12,
		deletedCount: 1,
		cleanCount: 10,
		errorCount: 1,
		channelCount: 2,
		topCategories: [{ name: "spam", count: 1 }],
		topFlags: [{ name: "link", count: 2 }],
		firstMessageAt: 0,
		lastMessageAt: 0,
		...overrides,
	}
}

describe("dayBounds", () => {
	it("brackets one local calendar day, not a 24h window", () => {
		const { start, end } = dayBounds("2026-12-07")
		const from = new Date(start)
		const to = new Date(end)
		expect(from.getFullYear()).toBe(2026)
		expect(from.getMonth()).toBe(11)
		expect(from.getDate()).toBe(7)
		expect(from.getHours()).toBe(0)
		expect(from.getMinutes()).toBe(0)
		expect(to.getDate()).toBe(8)
		expect(to.getHours()).toBe(0)
	})

	it("rolls the month and the year over", () => {
		expect(new Date(dayBounds("2026-12-31").end).getMonth()).toBe(0)
		expect(new Date(dayBounds("2026-12-31").end).getFullYear()).toBe(2027)
		expect(new Date(dayBounds("2028-02-28").end).getDate()).toBe(29)
	})

	it("rejects a day it cannot parse rather than guessing", () => {
		// A silent fallback here would summarise the wrong day and look fine.
		expect(() => dayBounds("7 Desember")).toThrow(/Invalid summary day/)
		expect(() => dayBounds("2026-12")).toThrow(/Invalid summary day/)
	})
})

describe("closedDays", () => {
	it("starts at yesterday — today is not over", () => {
		const days = closedDays({
			now: new Date(2026, 11, 8, 15, 0, 0).getTime(),
			maxBackfillDays: 3,
		})
		expect(days).toEqual(["2026-12-07", "2026-12-06", "2026-12-05"])
	})

	it("crosses a month boundary by calendar, not by subtracting 24h", () => {
		const days = closedDays({
			now: new Date(2026, 11, 1, 1, 0, 0).getTime(),
			maxBackfillDays: 2,
		})
		expect(days).toEqual(["2026-11-30", "2026-11-29"])
	})
})

describe("buildSummaryPrompt", () => {
	it("gives the model the counted numbers and nothing else", () => {
		const prompt = buildSummaryPrompt(digest())
		expect(prompt.user).toContain("Pesan terkirim: 12 di 2 channel")
		expect(prompt.user).toContain("Dihapus: 1, dibiarkan: 10, gagal dinilai: 1")
		expect(prompt.user).toContain("spam (1)")
		expect(prompt.user).toContain("link (2)")
		// The verdict is recorded elsewhere; a summary that recommends a
		// punishment would give the member two accounts of one decision.
		expect(prompt.system).toContain("Never recommend a punishment")
		expect(prompt.system).toContain("Never invent")
	})

	it("says 'tidak ada' rather than omitting an empty section", () => {
		const prompt = buildSummaryPrompt(
			digest({ topCategories: [], topFlags: [] }),
		)
		expect(prompt.user).toContain("Kategori pelanggaran: tidak ada")
		expect(prompt.user).toContain("Flag: tidak ada")
	})
})

describe("summariseDay", () => {
	it("writes one row per member and reports what it did", async () => {
		const save = vi.fn(async () => {})
		const summarize = vi.fn(async () => "Satu hari biasa.")
		const run = await summariseDay({
			repository: {
				collectDay: async () => [digest(), digest({ userId: "u2" })],
				summarisedUserIds: async () => new Set(),
				save,
			} as unknown as UserSummaryRepository,
			writer: { modelLabel: "m", summarize } as SummaryWriter,
			day: "2026-12-07",
			concurrency: 2,
		})
		expect(run).toEqual({
			day: "2026-12-07",
			members: 2,
			skipped: 0,
			written: 2,
			failed: 0,
		})
		expect(save).toHaveBeenCalledTimes(2)
	})

	it("skips a member who already has a row for that day", async () => {
		const save = vi.fn(async () => {})
		const summarize = vi.fn(async () => "x")
		const run = await summariseDay({
			repository: {
				collectDay: async () => [digest(), digest({ userId: "u2" })],
				summarisedUserIds: async () => new Set(["u1"]),
				save,
			} as unknown as UserSummaryRepository,
			writer: { modelLabel: "m", summarize } as SummaryWriter,
			day: "2026-12-07",
			concurrency: 2,
		})
		expect(run.skipped).toBe(1)
		expect(run.written).toBe(1)
		expect(summarize).toHaveBeenCalledTimes(1)
	})

	it("does not write a placeholder when the model fails", async () => {
		// This is the failure that matters: an invented sentence is
		// indistinguishable from a real one once it is in the table.
		const save = vi.fn(async () => {})
		const onMemberError = vi.fn()
		const run = await summariseDay({
			repository: {
				collectDay: async () => [digest(), digest({ userId: "u2" })],
				summarisedUserIds: async () => new Set(),
				save,
			} as unknown as UserSummaryRepository,
			writer: {
				modelLabel: "m",
				summarize: vi.fn(async (d: UserDayDigest) => {
					if (d.userId === "u1") throw new Error("model down")
					return "ok"
				}),
			} as SummaryWriter,
			day: "2026-12-07",
			concurrency: 2,
			onMemberError,
		})
		expect(run.failed).toBe(1)
		expect(run.written).toBe(1)
		expect(save).toHaveBeenCalledTimes(1)
		expect(onMemberError).toHaveBeenCalledWith(
			expect.objectContaining({ userId: "u1", day: "2026-12-07" }),
		)
	})

	it("does nothing at all for a day with no activity", async () => {
		const save = vi.fn(async () => {})
		const run = await summariseDay({
			repository: {
				collectDay: async () => [],
				summarisedUserIds: async () => new Set(),
				save,
			} as unknown as UserSummaryRepository,
			writer: {
				modelLabel: "m",
				summarize: vi.fn(),
			} as unknown as SummaryWriter,
			day: "2026-12-07",
			concurrency: 2,
		})
		expect(run.members).toBe(0)
		expect(save).not.toHaveBeenCalled()
	})
})
