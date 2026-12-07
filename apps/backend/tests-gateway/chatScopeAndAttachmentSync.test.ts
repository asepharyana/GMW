import { drizzle } from "drizzle-orm/node-postgres"
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest"
import * as schema from "../src/core/database/schema.js"
import { type IsolatedPool, tryCreateIsolatedPool } from "./isolated-pool.js"

const boundary = vi.hoisted(() => ({ db: null as unknown }))
vi.mock("../src/core/database/drizzle.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../src/core/database/drizzle.js")>()),
	getDatabase: () => boundary.db,
}))
const { executeTool } = await import("../src/plugins/chatbot/index.js")
const { MessagesCrud } = await import("../src/plugins/message-capture/index.js")
let isolation: IsolatedPool | null = null
beforeAll(async () => {
	isolation = await tryCreateIsolatedPool("chat_scope_attachments")
	if (!isolation) return
	for (const table of [
		"message_edits",
		"message_reactions",
		"channel_cultures",
	]) {
		await isolation.pool.query(
			`CREATE TABLE ${table} (LIKE public.${table} INCLUDING ALL)`,
		)
	}
	boundary.db = drizzle(isolation.pool, { schema })
})
afterAll(async () => {
	await isolation?.cleanup()
})
beforeEach(async () => {
	if (isolation)
		await isolation.pool.query(
			"TRUNCATE messages,attachments,message_edits,message_reactions,channel_cultures",
		)
})
async function seed(
	id: string,
	guild = "g",
	channel = "c",
	thread: string | null = null,
	at = 1000,
) {
	await isolation!.pool.query(
		`INSERT INTO messages(id,guild_id,channel_id,thread_id,user_id,username,content,created_at,ai_status,ready_for_work_at)
    VALUES($1,$2,$3,$4,'u','user',$1,$5,'analyzed',0)`,
		[id, guild, channel, thread, at],
	)
}

test.for([
	"get_message_detail",
	"get_message_context",
	"get_message_edits",
	"get_message_reactions",
])(
	"%s rejects IDs outside the active guild or channel",
	async (name, context) => {
		if (!isolation) return context.skip()
		await seed("foreign", "other-guild", "other-channel")
		await isolation.pool.query(
			"INSERT INTO message_edits(message_id,old_content,edited_at) VALUES('foreign','PRIVATE EDIT',1)",
		)
		await isolation.pool.query(`INSERT INTO message_reactions(id,message_id,guild_id,channel_id,user_id,username,emoji,reaction_type,created_at)
    VALUES('reaction','foreign','other-guild','other-channel','u','user','secret','add',1)`)
		const own = JSON.parse(
			await executeTool(name, {
				messageId: "foreign",
				guildId: "other-guild",
				channelId: "other-channel",
			}),
		)
		expect(JSON.stringify(own)).not.toContain('"error"')
		for (const scope of [
			{ guildId: "wrong" },
			{ channelId: "wrong" },
			{ guildId: "g", channelId: "c" },
		]) {
			const result = JSON.parse(
				await executeTool(name, { messageId: "foreign", ...scope }),
			)
			expect(result.id).toBeUndefined()
			if (name === "get_message_edits") expect(result.edits).toEqual([])
			else if (name === "get_message_reactions")
				expect(result.reactions).toEqual([])
			else expect(result.error).toBe("pesan tidak ditemukan")
		}
	},
)

test("thread messages and culture queries enforce their guild scope", async (context) => {
	if (!isolation) return context.skip()
	await seed("foreign", "other-guild", "other-channel", "thread")
	await isolation.pool.query(
		"INSERT INTO channel_cultures(channel_id,guild_id,culture_summary,last_analyzed_at) VALUES('other-channel','other-guild','PRIVATE CULTURE',1)",
	)
	expect(
		JSON.parse(
			await executeTool("get_thread_messages", {
				threadId: "thread",
				guildId: "g",
			}),
		).messages,
	).toEqual([])
	expect(
		JSON.parse(
			await executeTool("get_channel_culture", {
				channelId: "other-channel",
				guildId: "g",
			}),
		).error,
	).toBeDefined()
})

test("context stays inside the thread and orders equal timestamps around the anchor", async (context) => {
	if (!isolation) return context.skip()
	for (const [id, thread] of [
		["a", "t1"],
		["b", "t1"],
		["c", "t1"],
		["sibling", "t2"],
		["root", null],
	] as const)
		await seed(id, "g", "c", thread)
	await isolation.pool.query(
		"UPDATE messages SET edited_content='LATEST EDIT' WHERE id='b'",
	)
	const result = JSON.parse(
		await executeTool("get_message_context", {
			messageId: "b",
			guildId: "g",
			channelId: "c",
			before: 1,
			after: 1,
		}),
	)
	expect(result.messages.map((m: { id: string }) => m.id)).toEqual([
		"a",
		"b",
		"c",
	])
	expect(result.messages[1].content).toBe("LATEST EDIT")
	const root = JSON.parse(
		await executeTool("get_message_context", {
			messageId: "root",
			guildId: "g",
			before: 5,
			after: 5,
		}),
	)
	expect(root.messages.map((m: { id: string }) => m.id)).toEqual(["root"])
	const threadScope = JSON.parse(
		await executeTool("get_message_context", {
			messageId: "b",
			guildId: "g",
			channelId: "t1",
			before: 0,
			after: 0,
		}),
	)
	expect(threadScope.messages.map((m: { id: string }) => m.id)).toEqual(["b"])
})

test("an edit atomically replaces the active attachments and preserves retained upload state", async (context) => {
	if (!isolation) return context.skip()
	await seed("m")
	for (const id of ["removed", "kept"])
		await isolation.pool.query(
			`INSERT INTO attachments(id,message_id,guild_id,channel_id,user_id,filename,size,type,discord_url,upload_status,uploaded_url,created_at)
    VALUES($1,'m','g','c','u',$1,1,'image/png','https://old/'||$1,'uploaded','https://saved/'||$1,1)`,
			[id],
		)
	const item = (id: string) => ({
		id,
		name: id + ".png",
		size: 42,
		contentType: "image/png",
		url: "https://fresh/" + id,
	})
	await new MessagesCrud(boundary.db as never).updateMessageAsEdited(
		"m",
		"edited",
		2000,
		JSON.stringify({ attachments: [item("kept"), item("new")] }),
	)
	const { rows } = await isolation.pool.query(
		"SELECT id,discord_url,upload_status,uploaded_url FROM attachments ORDER BY id",
	)
	expect(rows.map((r) => r.id)).toEqual(["kept", "new"])
	expect(rows[0]).toMatchObject({
		discord_url: "https://fresh/kept",
		upload_status: "uploaded",
		uploaded_url: "https://saved/kept",
	})
	expect(rows[1].upload_status).toBe("pending")
	expect(
		(await isolation.pool.query("SELECT ai_status FROM messages WHERE id='m'"))
			.rows[0].ai_status,
	).toBe("pending")
	await new MessagesCrud(boundary.db as never).updateMessageAsEdited(
		"m",
		"no attachments",
		3000,
		JSON.stringify({ attachments: [] }),
	)
	expect(
		(await isolation.pool.query("SELECT id FROM attachments")).rows,
	).toEqual([])
})

test("an invalid attachment edit rolls back the message and all attachment changes", async (context) => {
	if (!isolation) return context.skip()
	await seed("m")
	await isolation.pool.query(`INSERT INTO attachments(id,message_id,guild_id,channel_id,user_id,filename,size,type,discord_url,created_at)
    VALUES('old','m','g','c','u','old.png',1,'image/png','https://old',1)`)
	await expect(
		new MessagesCrud(boundary.db as never).updateMessageAsEdited(
			"m",
			"bad edit",
			2000,
			JSON.stringify({
				attachments: [
					{
						id: "invalid",
						name: "invalid.png",
						size: -1,
						contentType: "image/png",
						url: null,
					},
				],
			}),
		),
	).rejects.toThrow()
	expect(
		(await isolation.pool.query("SELECT id FROM attachments")).rows,
	).toEqual([{ id: "old" }])
	expect(
		(
			await isolation.pool.query(
				"SELECT edited_content FROM messages WHERE id='m'",
			)
		).rows[0].edited_content,
	).toBeNull()
})
