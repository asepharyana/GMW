import { describe, expect, it } from "vitest"
import { toQueueStatus } from "../src/plugins/monitor.js"

/**
 * The queue frame the dashboard's ribbon renders.
 *
 * The bug this locks down: the ribbon, the top-bar pulse, the broadcaster
 * method, the Redis channel and the frontend type all existed, and NOTHING ever
 * published an `analysis_queue_status` frame. The ribbon therefore sat on
 * "Pipeline unknown" forever — the exact silent-failure presentation the
 * component was built to prevent, wearing the costume of a working monitor.
 *
 * The mapping is pure, so it is tested as a function: the publisher's timer and
 * its database read are the parts that need a live Postgres, and the meaning of
 * each field is what can silently drift.
 */
describe("toQueueStatus", () => {
	it("reports a healthy queue as idle with no error", () => {
		const frame = toQueueStatus({
			byState: { pending: 0, claimed: 0, analyzed: 120 },
			retryOverdue: 0,
			dead: 0,
		})
		expect(frame.queuedConversations).toBe(0)
		expect(frame.activeRequests).toBe(0)
		expect(frame.lastError).toBeNull()
	})

	it("counts waiting and in-flight work separately", () => {
		const frame = toQueueStatus({
			byState: { pending: 7, claimed: 2, analyzed: 0 },
			retryOverdue: 0,
			dead: 0,
		})
		expect(frame.queuedConversations).toBe(7)
		expect(frame.activeRequests).toBe(2)
		// Kept for the browser, which reads it: same fact, older name.
		expect(frame.activeTextRequests).toBe(2)
	})

	it("surfaces overdue retries as the fault, not as a guess", () => {
		const frame = toQueueStatus({
			byState: { pending: 40, claimed: 0, retry_wait: 12 },
			retryOverdue: 12,
			dead: 0,
		})
		expect(frame.lastError).toMatch(/12 retry/)
	})

	it("prefers the overdue-retry signal over dead rows, because it is the cause", () => {
		const frame = toQueueStatus({
			byState: {},
			retryOverdue: 3,
			dead: 9,
		})
		expect(frame.lastError).toMatch(/retry/)
	})

	it("reports automatic recovery when nothing is retrying", () => {
		const frame = toQueueStatus({ byState: {}, retryOverdue: 0, dead: 4 })
		expect(frame.lastError).toMatch(/4 message.*automatic recovery/)
		expect(frame.dead).toBe(4)
	})

	it("never reports the removed lanes or breaker as active", () => {
		// These fields are read by the ribbon; they must be constant, because the
		// lanes and the circuit breaker they described no longer exist.
		const frame = toQueueStatus({
			byState: { pending: 5 },
			retryOverdue: 0,
			dead: 0,
		})
		expect(frame.activeIndividualRequests).toBe(0)
		expect(frame.individualInFlightCount).toBe(0)
		expect(frame.individualCircuitBreakerActive).toBe(false)
		expect(frame.activeMediaRequests).toBe(0)
	})
})
