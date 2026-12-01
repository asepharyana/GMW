import { afterEach, expect, it, vi } from "vitest"
import { startRetentionCleanup } from "../src/application/gateway/retention.js"
import type { RetentionRepository } from "../src/infrastructure/repositories/retention.repository.js"

afterEach(() => vi.useRealTimers())

it("retention skips overlapping ticks and waits for active cleanup on stop", async () => {
	vi.useFakeTimers()
	let release!: () => void
	const pruneMessages = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				release = resolve
			}),
	)
	const pruneAttachments = vi.fn(async () => {})
	const stop = startRetentionCleanup({
		retention: {
			pruneMessages,
			pruneAttachments,
		} as unknown as RetentionRepository,
		settings: { intervalMs: 100, messagesDays: 7, attachmentsDays: 3 },
	})
	await vi.advanceTimersByTimeAsync(1_000)
	expect(pruneMessages).toHaveBeenCalledTimes(1)
	expect(pruneAttachments).not.toHaveBeenCalled()
	let stopped = false
	const draining = stop().then(() => {
		stopped = true
	})
	await Promise.resolve()
	expect(stopped).toBe(false)
	release()
	await draining
	expect(pruneAttachments).toHaveBeenCalledWith(3)
	await vi.advanceTimersByTimeAsync(1_000)
	expect(pruneMessages).toHaveBeenCalledTimes(1)
	expect(vi.getTimerCount()).toBe(0)
})

it("retention recovers after a failed cleanup", async () => {
	vi.useFakeTimers()
	const pruneMessages = vi
		.fn()
		.mockRejectedValueOnce(new Error("db unavailable"))
		.mockResolvedValue(undefined)
	const pruneAttachments = vi.fn(async () => {})
	const stop = startRetentionCleanup({
		retention: {
			pruneMessages,
			pruneAttachments,
		} as unknown as RetentionRepository,
		settings: { intervalMs: 100 },
	})
	await vi.advanceTimersByTimeAsync(100)
	expect(pruneMessages).toHaveBeenCalledTimes(2)
	expect(pruneAttachments).toHaveBeenCalledTimes(1)
	await stop()
	expect(vi.getTimerCount()).toBe(0)
})
