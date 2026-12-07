import { afterAll, beforeAll, expect, test } from "vitest"
import { ModerationWorker } from "../src/plugins/ai-moderation/index.js"
import { type IsolatedPool, tryCreateIsolatedPool } from "./isolated-pool.js"
import { nicknameFixtureVerdict } from "./nicknameFixture.js"

let isolation: IsolatedPool | null = null
beforeAll(async () => {
	isolation = await tryCreateIsolatedPool("edited_content_wiring")
})
afterAll(async () => {
	await isolation?.cleanup()
})

test.for([
	{ original: "halo", edited: "dasar goblok lu", status: "deleted" },
	{ original: "dasar goblok lu", edited: "halo", status: "clean" },
	{ original: "dasar goblok lu", edited: "", status: "clean" },
])(
	"judges the latest edit, including an empty edit: $status",
	async ({ original, edited, status }, context) => {
		if (!isolation) return context.skip()
		const pool = isolation.pool
		await pool.query(
			"TRUNCATE messages, verdicts, analysis_attempts, attachments",
		)
		await pool.query(
			`INSERT INTO messages
    (id,guild_id,channel_id,user_id,username,content,edited_content,created_at,ai_status,ready_for_work_at)
    VALUES ('edited','g','c','u','user',$1,$2,1,'pending',0)`,
			[original, edited],
		)
		let prompt = ""
		const worker = new ModerationWorker(
			pool,
			{
				complete: async (req) => {
					const nickname = nicknameFixtureVerdict(req)
					if (nickname !== null) return nickname
					prompt = req.user
					return JSON.stringify({
						results: [
							{
								message_id: "edited",
								status,
								categories: status === "deleted" ? ["harassment"] : [],
								flags: status === "deleted" ? ["harassment"] : [],
								confidence: 0.95,
								score: 0.5,
								analysis:
									status === "deleted"
										? "Hinaan langsung pada pengguna."
										: "Sapaan atau teks yang telah dihapus.",
							},
						],
					})
				},
			},
			{ claimBatchSize: 1, contextWindow: 0 },
		)
		await worker.runOnce()
		const body = prompt.match(/<message [^>]+>\n([\s\S]*?)\n\n<\/message>/)?.[1]
		expect(body).toBe(edited)
		const result = await pool.query(
			"SELECT status FROM verdicts WHERE message_id='edited'",
		)
		expect(result.rows[0].status).toBe(status)
	},
)
