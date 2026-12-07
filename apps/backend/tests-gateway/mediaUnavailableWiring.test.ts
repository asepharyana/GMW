/**
 * End-to-end: a message whose vision description FAILED must reach the model
 * with an explicit "unavailable" marker, not with nothing.
 *
 * Production shape, verbatim: the vision alias had no credentials in 9router,
 * `generateVisionDescription` returned "", and the prompt carried only
 * "[Attachment: HYynrkBXIAAv7xU.png]". The model then answered "Pesan berupa
 * lampiran gambar tanpa teks; tidak ada indikasi pelanggaran aturan" at
 * confidence 0.85 — a clean verdict about an image it never saw, for every
 * image posted.
 *
 * A unit test on MEDIA_RULES alone would pass while the marker was never
 * rendered, which is exactly how the link/embed and vision-description bugs
 * survived before. So this asserts the CAPTURED PROMPT.
 */

import type pg from "pg"
import { expect, test } from "vitest"
import type { LlmGateway } from "../src/plugins/ai-moderation/index.js"
import {
	buildSystemPrompt,
	clearPromptCache,
	ModerationWorker,
} from "../src/plugins/ai-moderation/index.js"
import { type IsolatedPool, tryCreateIsolatedPool } from "./isolated-pool.js"

let pool: pg.Pool
let isolation: IsolatedPool | null = null

interface Captured {
	user: string
	system: string
}

/** A worker whose vision gateway always fails, like the production outage. */
function workerWithBrokenVision(
	capture: (c: Captured) => void,
): ModerationWorker {
	const gateway: LlmGateway = {
		modelLabel: "scripted",
		async complete(req) {
			capture({ user: req.user, system: req.system })
			const id = /<message id="([^"]+)"/.exec(req.user)?.[1] ?? ""
			return JSON.stringify({
				results: [
					{
						message_id: id,
						status: "clean",
						flags: ["media_unavailable"],
						categories: [],
						confidence: 0.9,
						score: 0,
						analysis: "Lampiran tidak bisa dibaca.",
						evidence: [],
					},
				],
			})
		},
	}
	const vision: LlmGateway = {
		modelLabel: "broken-vision",
		async complete() {
			// The exact production failure, so the description comes back empty.
			throw new Error("No credentials are serving multimodal right now")
		},
	}
	return new ModerationWorker(
		pool,
		gateway,
		{
			leaseMs: 60_000,
			llmTimeoutMs: 10_000,
			visionTimeoutMs: 5_000,
			idlePollMs: 10,
			claimBatchSize: 10,
		},
		vision,
	)
}

test("an image whose description failed is marked unavailable in the prompt", async () => {
	isolation = await tryCreateIsolatedPool("media_unavailable_wiring", {
		max: 4,
	})
	if (!isolation) return expect(true).toBe(true)
	pool = isolation.pool

	await pool.query(
		"TRUNCATE messages, verdicts, analysis_attempts, attachments",
	)
	// The reported message, shape for shape: a bare image attachment whose
	// `content` was rewritten to "[Attachment: ...]" by capture.
	await pool.query(
		`INSERT INTO messages
       (id, guild_id, channel_id, user_id, username, content, created_at,
        ai_status, ready_for_work_at, metadata)
     VALUES ($1,'g1','1206217214274048050','1107979635851006002','azumi',
             '[Attachment: HYynrkBXIAAv7xU.png]',$2,'pending',0,$3)`,
		[
			"1579088450806612139",
			Date.now(),
			JSON.stringify({
				embeds: [],
				stickers: [],
				attachments: [
					{
						id: "1579088450236456970",
						name: "HYynrkBXIAAv7xU.png",
						url: "https://cdn.discordapp.com/attachments/1206217214274048050/1579088450236456970/HYynrkBXIAAv7xU.png",
						contentType: "image/png",
						size: 975859,
						width: 1200,
						height: 1200,
						duration: null,
						description: null,
					},
				],
			}),
		],
	)
	await pool.query(
		`INSERT INTO attachments
       (id, message_id, guild_id, channel_id, user_id, filename, size, type, discord_url, created_at)
     VALUES ('1579088450236456970','1579088450806612139','g1',
             '1206217214274048050','1107979635851006002',
             'HYynrkBXIAAv7xU.png',975859,'image/png',
             'https://cdn.discordapp.com/attachments/1206217214274048050/1579088450236456970/HYynrkBXIAAv7xU.png',
             $1)`,
		[Date.now()],
	)

	let prompt = ""
	let system = ""
	await workerWithBrokenVision((c) => {
		prompt = c.user
		system = c.system
	}).runOnce()

	expect(prompt).toContain("1579088450806612139")
	// The marker that tells the model it does not know what is in the image.
	expect(prompt).toContain('<media_analysis unavailable="true">')
	expect(prompt).toContain("TIDAK BISA DIBACA")
	// And the rule explaining what to do with it.
	clearPromptCache()
	expect(system).toBe(buildSystemPrompt({ mode: "mixed" }))
	expect(system).toContain("media_unavailable")

	await isolation?.cleanup()
})
