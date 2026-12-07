/** ai-moderation worker loop: start, heartbeat and stop the claim cycle. */

import { createChildLogger } from "../../core/logger/index.js"
import { claim } from "./worker-claim.js"
import type { ModerationWorker } from "./worker-context.js"
import { runOnce } from "./worker-run.js"

const workerLog = createChildLogger("ai-moderation")

export async function start(ctx: ModerationWorker): Promise<void> {
	ctx.stopped = false
	ctx.loop = (async () => {
		let sinceReclaim = 0
		let heartbeat: ReturnType<typeof setInterval> | undefined
		while (!ctx.stopped) {
			let didWork = false
			// Push the lease forward while the batch is in flight. The lease is
			// sized for the batch's worst case (ten vision waves plus the
			// moderation call), so a crash costs the queue that entire window
			// before `reclaim_expired_claims` can return the rows — 25 minutes at
			// the shipped defaults, for work nobody is doing any more.
			//
			// The renewal is safe because it only ever EXTENDS a lease this worker
			// still holds, and the guard `worker_id = $2` means a batch that lost
			// its lease to a peer (or was already committed) renews nothing. That
			// is what stops a slow-but-alive worker from resurrecting rows another
			// worker is already processing.
			heartbeat = setInterval(() => {
				void renewLease(ctx).catch((e: unknown) => {
					workerLog.warn(
						{
							workerId: ctx.workerId,
							err: e instanceof Error ? e.message : e,
						},
						"lease renewal failed — the lease will still lapse on its own",
					)
				})
			}, ctx.config.leaseMs / 3)
			heartbeat.unref?.()
			try {
				didWork = await runOnce(ctx)
			} catch (e) {
				// Never let one bad batch kill the loop — that is precisely how v1
				// lost work. Log and keep polling.
				workerLog.error(
					{
						workerId: ctx.workerId,
						err: e instanceof Error ? e.message : e,
					},
					"batch failed; continuing",
				)
			} finally {
				if (heartbeat) clearInterval(heartbeat)
			}
			// Reclaim every ~10 idle polls; cheap, and it is what rescues work
			// abandoned by a crashed peer.
			sinceReclaim += 1
			if (sinceReclaim >= 10) {
				sinceReclaim = 0
				try {
					const { rows } = await ctx.pool.query<{
						reclaim_expired_claims: number
					}>("SELECT reclaim_expired_claims()")
					const n = rows[0]?.reclaim_expired_claims ?? 0
					if (n > 0) {
						workerLog.info({ reclaimed: n }, "reclaimed expired claims")
					}
				} catch (e) {
					workerLog.warn({ err: e }, "reclaim failed")
				}
			}
			if (!didWork && !ctx.stopped) {
				await sleep(ctx.config.idlePollMs)
			}
		}
	})()
}
export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}
/**
 * Extend this worker's lease on everything it currently holds.
 *
 * Scoped to `worker_id = $1` and to `ai_status = 'claimed'`, so it can only
 * ever renew this worker's own in-flight batch. A batch that has already
 * committed (or whose lease a peer reclaimed and took over) matches nothing
 * and the statement is a no-op — which is the property that makes a
 * heartbeat safe to run on a timer without knowing whether the batch is
 * still going.
 */
export async function renewLease(ctx: ModerationWorker): Promise<void> {
	const leaseMs = ctx.config.leaseMs
	await ctx.pool.query(
		`UPDATE messages
          SET lease_until = (extract(epoch from now())*1000)::bigint + $2
        WHERE worker_id = $1
          AND ai_status = 'claimed'`,
		[ctx.workerId, leaseMs],
	)
}
export async function stop(ctx: ModerationWorker): Promise<void> {
	ctx.stopped = true
	// Release in-flight claims so a peer can take over immediately rather than
	// waiting out the lease.
	try {
		await ctx.pool.query(
			`UPDATE messages
            SET ai_status = 'pending', worker_id = NULL, lease_until = NULL
          WHERE ai_status = 'claimed' AND worker_id = $1`,
			[ctx.workerId],
		)
	} catch (e) {
		workerLog.warn({ err: e }, "failed to release claims on stop")
	}
	await ctx.loop
}
