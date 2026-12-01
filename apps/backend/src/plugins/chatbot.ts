/** chatbot: feature implementation and public API in one module. */

import { os } from "@orpc/server"
import type { SQL } from "drizzle-orm"
import {
	and,
	count,
	countDistinct,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	or,
} from "drizzle-orm"
import { z } from "zod"
import { getDatabase } from "../core/database/drizzle.js"
import type { DatabaseHandle } from "../core/database/handle.js"
import {
	channelCulturesTable,
	chatbotMessagesTable,
	messageReviewsTable,
	messagesTable,
	userProfilesTable,
	verdictsTable,
} from "../core/database/schema.js"
import { createChildLogger } from "../core/logger/index.js"
import { mutationProcedure } from "../core/orpc/mutation-guard.js"
import { definePlugin } from "../core/plugins.js"
import { parseLenientJsonValue } from "../core/utils/lenientJson.js"

// Repository

const logger = createChildLogger("chatbot.repository")

export interface ChatbotContext {
	messageCount?: number
	activeParticipants?: number
	lastActivity?: string
	topicsDiscussed?: string[]
	guildId?: string
	channelId?: string
}

export interface SaveConversationInput {
	userId: string
	userMessage: string
	botResponse: string
	context?: ChatbotContext
	timestamp: Date
}

export interface ChatbotHistoryRow {
	id: string
	user_id: string
	user_message: string
	bot_response: string
	context: ChatbotContext | null
	/**
	 * Epoch milliseconds, NOT an ISO string.
	 *
	 * `chatbot_messages.created_at` is a bigint column and the query below
	 * returns `Number(r.created_at)`. This said `string`, which nothing caught
	 * until P4 gave the frontend oRPC's real `RouterClient` type — the frontend's
	 * hand-written mirror claimed `number`, the backend claimed `string`, and the
	 * two met only through an `as unknown as` cast. Declared honestly so the two
	 * sides finally agree.
	 */
	created_at: number
}

export class ChatbotRepository {
	constructor(private readonly db: DatabaseHandle) {}
	async saveConversation(input: SaveConversationInput): Promise<void> {
		await this.db.insert(chatbotMessagesTable).values({
			user_id: input.userId,
			user_message: input.userMessage,
			bot_response: input.botResponse,
			context: input.context ?? {},
			created_at: input.timestamp,
		})
		logger.debug({ userId: input.userId }, "Conversation saved")
	}
	async getChatHistory(
		userId: string,
		limit: number,
	): Promise<ChatbotHistoryRow[]> {
		// Newest-first, then reversed — same shape as the Prisma query it
		// replaces. The reverse is load-bearing: the UI renders oldest-to-newest,
		// so selecting ascending and reversing would keep the OLDEST `limit` rows
		// instead of the newest.
		const rows = await this.db
			.select()
			.from(chatbotMessagesTable)
			.where(eq(chatbotMessagesTable.user_id, userId))
			.orderBy(desc(chatbotMessagesTable.created_at))
			.limit(limit)
		logger.debug({ userId, count: rows.length }, "Chat history fetched")
		return rows.reverse() as unknown as ChatbotHistoryRow[]
	}
	async clearChatHistory(userId: string): Promise<void> {
		// Prisma's `deleteMany` returned `{count}`; Drizzle's `delete` returns the
		// rows it removed, so the count is taken from the returning clause.
		const deleted = await this.db
			.delete(chatbotMessagesTable)
			.where(eq(chatbotMessagesTable.user_id, userId))
			.returning({ id: chatbotMessagesTable.id })
		logger.info({ userId, deletedRows: deleted.length }, "Chat history cleared")
	}
}

// Schemas

export const contextSchema = z.object({
	messageCount: z.number().int().nonnegative().optional(),
	activeParticipants: z.number().int().nonnegative().optional(),
	lastActivity: z.string().datetime().optional(),
	topicsDiscussed: z.array(z.string()).optional(),
	guildId: z.string().optional(),
	channelId: z.string().optional(),
})

export const chatRequestSchema = z.object({
	message: z.string().min(1, "Message is required"),
	context: contextSchema.optional(),
})

// Tool definitions

/**
 * Static tool *definitions* for the chatbot LLM (OpenAI function-calling
 * format). Kept separate from the executor (chatbot.tools.ts) so the schema
 * the model depends on can be imported without pulling in the database /
 * config layer.
 *
 * The chatbot is a server-watcher agent: it can answer about ANY server
 * situation — activity, moderation queue, specific users, channels, voice
 * recordings, AI correction history, and trends over time — by calling these
 * tools, which the executor implements against real tables.
 */
export interface ToolDef {
	type: "function"
	function: {
		name: string
		description: string
		parameters: {
			type: "object"
			properties: Record<string, unknown>
			required?: string[]
		}
	}
}

// Parameter schemas shared by most tools.
const guildIdParam = { type: "string", description: "ID server (opsional)." }

const channelIdParam = { type: "string", description: "ID channel (opsional)." }

const userIdParam = { type: "string", description: "ID user (wajib)." }

export const tools: ToolDef[] = [
	{
		type: "function",
		function: {
			name: "get_server_stats",
			description:
				"Ambil statistik ringkas server/guild: total pesan, user aktif, jumlah pesan yang dihapus (deleted) dan yang clean. Panggil untuk jawab pertanyaan umum soal kondisi server. guildId/channelId otomatis ter-isi dari scope; kosongkan untuk semua data.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_top_channels",
			description:
				"Ambil daftar channel paling aktif (jumlah pesan terbanyak). Panggil untuk 'channel mana paling ramai' atau aktivitas per-channel.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					limit: {
						type: "number",
						description: "Jumlah channel teratas (default 5, max 10).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_recent_activity",
			description:
				"Ambil pesan terbaru di server: siapa, di channel mana, jam berapa, isinya. Panggil untuk 'lagi ngapain' / aktivitas terbaru.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: {
						type: "number",
						description: "Jumlah pesan terakhir (default 5, max 20).",
					},
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_top_flagged",
			description:
				"Ambil pesan yang di-flag AI (beserta alasan, status keputusan, analysis). Panggil untuk bahas pesan bermasalah / kerjaan moderator.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah pesan (default 5)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "search_messages",
			description:
				"Cari pesan berdasarkan kata atau frasa di isi pesan (case-insensitive). Untuk beberapa kata kunci alternatif, pisahkan dengan koma. Untuk 'ada yang bahas X gak?' / temukan topik tertentu. Hindari kata terlalu umum.",
			parameters: {
				type: "object",
				properties: {
					query: {
						type: "string",
						description: "Kata kunci pencarian (wajib).",
					},
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah hasil (default 5)." },
				},
				required: ["query"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_messages",
			description:
				"Ambil pesan terbaru dari satu user tertentu (user_id), opsional di-scope ke guild/channel. Untuk 'chat si A gimana akhir-akhir ini?' — butuh user_id.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
					channelId: channelIdParam,
					limit: { type: "number", description: "Jumlah pesan (default 10)." },
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_profile",
			description:
				"Ambil ringkasan profil AI dari seorang user (pola perilaku, gaya bicara) dari tabel user_profiles. Untuk 'siapa si A?' / konteks perilaku. Butuh user_id.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_user_reputation",
			description:
				"Cek status skor reputasi per-user. CATATAN: fitur trust score per-user telah dihapus dari sistem — tool ini menjawab 'unavailable' dan menyarankan rasio flag vs total sebagai pengganti.",
			parameters: {
				type: "object",
				properties: {
					userId: userIdParam,
					guildId: guildIdParam,
				},
				required: ["userId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_channel_culture",
			description:
				"Ambil ringkasan norma/slang channel dari tabel channel_cultures (AI-generated). Untuk 'norma channel ini gimana?' / konteks sebelum nge-flag. Butuh channel_id.",
			parameters: {
				type: "object",
				properties: {
					channelId: { type: "string", description: "ID channel (wajib)." },
				},
				required: ["channelId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_detail",
			description:
				"Ambil 1 pesan lengkap beserta hasil analisis AI-nya (status, flags, score, kategori, analysis, alasan penghapusan). Untuk jelasin keputusan moderasi pada pesan tertentu. Butuh message_id.",
			parameters: {
				type: "object",
				properties: {
					messageId: { type: "string", description: "ID pesan (wajib)." },
				},
				required: ["messageId"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_message_reviews",
			description:
				"Ambil antrean review moderasi manual (message_reviews) berdasarkan status: pending/approved/rejected/escalated. Untuk 'ada review moderasi pending?' / cek kerjaan human moderator. guildId otomatis ter-isi.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					status: {
						type: "string",
						description:
							"Status review: pending / approved / rejected / escalated (opsional, default semua).",
					},
					limit: { type: "number", description: "Jumlah (default 10)." },
				},
			},
		},
	},
	{
		type: "function",
		function: {
			name: "get_moderation_timeline",
			description:
				"Ambil tren harian: per hari, jumlah total pesan vs yang dihapus (deleted) vs clean. Untuk 'minggu ini pelanggaran naik?' / lihat tren moderasi. guildId otomatis ter-isi.",
			parameters: {
				type: "object",
				properties: {
					guildId: guildIdParam,
					channelId: channelIdParam,
					days: {
						type: "number",
						description: "Jumlah hari ke belakang (default 14, max 60).",
					},
				},
			},
		},
	},
]

// Tool execution

/**
 * Executor for the chatbot's server-watcher tools. The tool *definitions*
 * live in chatbot.toolDefs.ts (no DB import); this file implements each one
 * against the real database.
 *
 * Every query goes through the Drizzle query builder with bound parameters, so
 * model-supplied arguments cannot inject SQL.
 */
const chatbot_toolsLogger = createChildLogger("chatbot.tools")

/** Saturating counter of chatbot tool execution errors (for observability). */
export let toolErrors = 0

const TOOL_ERROR_CAP = 1000

function toolExecError(err: unknown, name: string): string {
	if (toolErrors < TOOL_ERROR_CAP) toolErrors++
	const detail = (err as Error)?.message ?? "unknown"
	chatbot_toolsLogger.warn(
		{ tool: name, error: detail },
		"Chatbot tool execution failed",
	)
	return `Tool ${name} gagal: ${detail}`
}

/**
 * Read an id argument, whatever shape the model used.
 *
 * `userId` used to be read with `typeof args.userId === "string"` only, so a
 * model that wrote the snowflake as a NUMBER produced `undefined` — and
 * `userMessages(undefined, …)` then queried the whole guild instead of one
 * user, answering a question nobody asked. A number, a numeric string and a
 * quoted id all address the same member, so all three are accepted.
 */
export function readIdArg(value: unknown): string | undefined {
	if (typeof value === "string") {
		const trimmed = value.trim().replace(/^["'`]+|["'`]+$/g, "")
		return trimmed.length > 0 ? trimmed : undefined
	}
	if (typeof value === "number" && Number.isFinite(value)) return String(value)
	return undefined
}

/**
 * Read a free-text query argument.
 *
 * The plural spelling is accepted because models ask for several terms at once:
 * `{"queries":["judi","togel"]}` reached the old code as an absent `query`, the
 * tool searched for the EMPTY string, and the model then reported the resulting
 * flood of rows as if it had searched for something.
 */
export function readQueryArg(args: Record<string, unknown>): string {
	return readSearchTermsArg(args).join(" ")
}

/**
 * Read search phrases without collapsing a model's `queries` array into one
 * exact phrase. A singular `query` remains intact; comma/semicolon separated
 * entries and plural fields are alternatives, so any matching phrase can find
 * a message.
 */
export function readSearchTermsArg(args: Record<string, unknown>): string[] {
	const single = args.query ?? args.q ?? args.keyword ?? args.search
	if (typeof single === "string" && single.trim().length > 0) {
		return splitSearchTerms(single)
	}
	const many = args.queries ?? args.keywords ?? args.terms
	if (Array.isArray(many)) {
		return uniqueSearchTerms(
			many.flatMap((value) =>
				typeof value === "string" ? splitSearchTerms(value) : [],
			),
		)
	}
	if (typeof many === "string" && many.trim().length > 0) {
		const trimmed = many.trim()
		try {
			const parsed: unknown = JSON.parse(trimmed)
			if (Array.isArray(parsed)) {
				return uniqueSearchTerms(
					parsed.flatMap((value) =>
						typeof value === "string" ? splitSearchTerms(value) : [],
					),
				)
			}
		} catch {
			// A comma-separated string is also a common provider representation.
		}
		return splitSearchTerms(trimmed)
	}
	return []
}

function splitSearchTerms(value: string): string[] {
	return uniqueSearchTerms(
		value
			.split(/[,;]+/)
			.map((term) => term.trim().replace(/^["'`]+|["'`]+$/g, ""))
			.filter((term) => term.length > 0),
	)
}

function uniqueSearchTerms(terms: string[]): string[] {
	const seen = new Set<string>()
	return terms.filter((term) => {
		const key = term.toLocaleLowerCase()
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

/** Escape LIKE metacharacters so a user searching for `%` or `_` gets literal matches. */
export function searchPatterns(terms: string[]): string[] {
	return uniqueSearchTerms(
		terms.map((term) => term.trim()).filter(Boolean),
	).map((term) => `%${term.replace(/[\\%_]/g, "\\$&")}%`)
}

/** Executes a tool call against the real DB and returns a readable result. */
export async function executeTool(
	name: string,
	args: Record<string, unknown>,
): Promise<string> {
	const guildId = readIdArg(args.guildId)
	const channelId = readIdArg(args.channelId)
	const userId = readIdArg(args.userId ?? args.user_id ?? args.memberId)
	const limitRaw =
		typeof args.limit === "number" ? args.limit : Number(args.limit) || 5
	const limit = Math.min(Math.max(1, Math.round(limitRaw)), 20)
	try {
		switch (name) {
			case "get_server_stats":
				return await serverStats(guildId, channelId)
			case "get_top_channels":
				return await topChannels(guildId, limit)
			case "get_recent_activity":
				return await recentActivity(guildId, channelId, limit)
			case "get_top_flagged":
				return await topFlagged(guildId, channelId, limit)
			case "search_messages":
				return await searchMessages(
					readSearchTermsArg(args),
					guildId,
					channelId,
					limit,
				)
			case "get_user_messages":
				return await userMessages(userId, guildId, channelId, limit)
			case "get_user_profile":
				return await userProfile(userId, guildId)
			case "get_user_reputation":
				return await userReputation(userId, guildId)
			case "get_channel_culture":
				return await channelCulture(
					typeof args.channelId === "string" ? args.channelId : undefined,
				)
			case "get_message_detail":
				return await messageDetail(
					typeof args.messageId === "string" ? args.messageId : undefined,
				)
			case "get_message_reviews":
				return await messageReviews(
					guildId,
					typeof args.status === "string" ? args.status : undefined,
					limit,
				)
			case "get_moderation_timeline":
				return await moderationTimeline(
					guildId,
					channelId,
					typeof args.days === "number"
						? Math.min(Math.max(1, args.days), 60)
						: 14,
				)
			default:
				return `Unknown tool: ${name}`
		}
	} catch (error) {
		// Best-effort: if a tool fails, return readable error instead of crashing
		return toolExecError(error, name)
	}
}

// ── Query helpers ──────────────────────────────────────────
/**
 * The guild/channel scope shared by most message tools.
 *
 * Was a Prisma `where` object literal; now a list of Drizzle conditions that
 * the caller folds into `and(...)`. An absent scope yields an empty list, and
 * `and()` of nothing is `undefined` — which Drizzle treats as "no filter", the
 * same as Prisma's `{}`.
 */
function scopeMessages(guildId?: string, channelId?: string): SQL[] {
	const conditions: SQL[] = []
	if (guildId) conditions.push(eq(messagesTable.guild_id, guildId))
	if (channelId) conditions.push(eq(messagesTable.channel_id, channelId))
	return conditions
}

// ── Tool executors ──────────────────────────────────────────
async function serverStats(
	guildId?: string,
	channelId?: string,
): Promise<string> {
	const db = getDatabase()
	const scope = scopeMessages(guildId, channelId)
	// The verdict counts join through `messages` because the scope is stated in
	// message columns (guild_id/channel_id) and `verdicts` carries neither.
	const verdictScope = (status: "deleted" | "clean") =>
		and(
			eq(verdictsTable.status, status),
			inArray(
				verdictsTable.message_id,
				db
					.select({ id: messagesTable.id })
					.from(messagesTable)
					.where(and(...scope)),
			),
		)
	const [totalRows, activeRows, flaggedRows, cleanRows] = await Promise.all([
		db
			.select({ n: count() })
			.from(messagesTable)
			.where(and(...scope)),
		// `distinct: ["user_id"]` becomes COUNT(DISTINCT …) rather than a fetch of
		// unique rows — same number, one value instead of N.
		db
			.select({ n: countDistinct(messagesTable.user_id) })
			.from(messagesTable)
			.where(and(...scope)),
		db
			.select({ n: count() })
			.from(verdictsTable)
			.where(verdictScope("deleted")),
		db.select({ n: count() }).from(verdictsTable).where(verdictScope("clean")),
	])
	return JSON.stringify({
		total_messages: totalRows[0]?.n ?? 0,
		active_users: activeRows[0]?.n ?? 0,
		flagged: flaggedRows[0]?.n ?? 0,
		clean: cleanRows[0]?.n ?? 0,
	})
}

async function topChannels(guildId?: string, limit = 5): Promise<string> {
	const db = getDatabase()
	const rows = await db
		.select({ channel_id: messagesTable.channel_id, n: count() })
		.from(messagesTable)
		.where(and(...scopeMessages(guildId)))
		.groupBy(messagesTable.channel_id)
		// `orderBy: {_count: {channel_id: "desc"}}` ranked by the grouped count.
		.orderBy(desc(count()))
		.limit(limit)
	return JSON.stringify(
		rows.map((r) => ({ channel_id: r.channel_id, count: r.n })),
	)
}

async function recentActivity(
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	const rows = await db
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			user_id: messagesTable.user_id,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(and(...scopeMessages(guildId, channelId)))
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

async function topFlagged(
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	// Prisma selected a nested `messages { … }` relation off each verdict. There
	// is no Drizzle equivalent, so this is an explicit inner join — safe because
	// `verdicts.message_id` is the PK of a to-one relation, so a deleted verdict
	// without a message row cannot exist.
	//
	// The verdict columns are aliased `verdict_*` in the SELECT because the JSON
	// handed to the model keeps both the message fields and the judgement, and
	// `status` exists on only one side here.
	const rows = await db
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			// Pipeline position — NOT the judgement. Kept so the chatbot can report
			// "still pending" honestly.
			ai_status: messagesTable.ai_status,
			created_at: messagesTable.created_at,
			verdict_status: verdictsTable.status,
			verdict_flags: verdictsTable.flags,
			verdict_analysis: verdictsTable.analysis,
			verdict_score: verdictsTable.score,
		})
		.from(verdictsTable)
		.innerJoin(messagesTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(
			and(
				eq(verdictsTable.status, "deleted"),
				...scopeMessages(guildId, channelId),
			),
		)
		// Ranked by the decision, then by how hard the model judged it. `score` is
		// a number, so this is a real ranking and not a lexical sort.
		.orderBy(desc(verdictsTable.score), desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

async function searchMessages(
	queries: string[],
	guildId?: string,
	channelId?: string,
	limit = 5,
): Promise<string> {
	const db = getDatabase()
	const patterns = searchPatterns(queries)
	if (patterns.length === 0) return JSON.stringify({ error: "query kosong" })
	const match = or(
		...patterns.map((pattern) => ilike(messagesTable.content, pattern)),
	)
	const rows = await db
		.select({
			id: messagesTable.id,
			username: messagesTable.username,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(and(match, ...scopeMessages(guildId, channelId)))
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

async function userMessages(
	userId?: string,
	guildId?: string,
	channelId?: string,
	limit = 10,
): Promise<string> {
	const db = getDatabase()
	if (!userId) return JSON.stringify({ error: "userId wajib" })
	const rows = await db
		.select({
			id: messagesTable.id,
			channel_id: messagesTable.channel_id,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
		})
		.from(messagesTable)
		.where(
			and(
				eq(messagesTable.user_id, userId),
				...scopeMessages(guildId, channelId),
			),
		)
		.orderBy(desc(messagesTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

async function userProfile(userId?: string, guildId?: string): Promise<string> {
	const db = getDatabase()
	if (!userId) return JSON.stringify({ error: "userId wajib" })
	const rows = await db
		.select({
			user_id: userProfilesTable.user_id,
			guild_id: userProfilesTable.guild_id,
			profile_summary: userProfilesTable.profile_summary,
			last_analyzed_at: userProfilesTable.last_analyzed_at,
		})
		.from(userProfilesTable)
		.where(
			guildId
				? and(
						eq(userProfilesTable.user_id, userId),
						eq(userProfilesTable.guild_id, guildId),
					)
				: eq(userProfilesTable.user_id, userId),
		)
		.limit(1)
	return JSON.stringify(rows[0] ?? { error: "profil tidak ditemukan" })
}

async function userReputation(
	_userId?: string,
	_guildId?: string,
): Promise<string> {
	// The per-user reputation feature (trust scores, streaks, infractions) was
	// removed from the gateway (migration 0016 drops user_reputations). Return
	// an honest "unavailable" answer from the derived moderation signals instead
	// of querying the now-dropped table.
	return JSON.stringify({
		available: false,
		message:
			"Skor trust/skala reputasi per-user telah dihapus dari sistem. Gunakan rasio pesan ter-flag vs total untuk menilai risiko (lihat dashboard Users).",
	})
}

async function channelCulture(channelId?: string): Promise<string> {
	const db = getDatabase()
	if (!channelId) return JSON.stringify({ error: "channelId wajib" })
	const rows = await db
		.select({
			channel_id: channelCulturesTable.channel_id,
			culture_summary: channelCulturesTable.culture_summary,
			last_analyzed_at: channelCulturesTable.last_analyzed_at,
		})
		.from(channelCulturesTable)
		.where(eq(channelCulturesTable.channel_id, channelId))
		.limit(1)
	return JSON.stringify(rows[0] ?? { error: "culture tidak ditemukan" })
}

async function messageDetail(messageId?: string): Promise<string> {
	const db = getDatabase()
	if (!messageId) return JSON.stringify({ error: "messageId wajib" })
	const rows = await db
		.select({
			id: messagesTable.id,
			guild_id: messagesTable.guild_id,
			channel_id: messagesTable.channel_id,
			user_id: messagesTable.user_id,
			username: messagesTable.username,
			content: messagesTable.content,
			created_at: messagesTable.created_at,
			ai_status: messagesTable.ai_status,
			ai_moderation_flags: messagesTable.ai_moderation_flags,
			ai_moderation_score: messagesTable.ai_moderation_score,
			ai_categories: messagesTable.ai_categories,
			ai_analysis: messagesTable.ai_analysis,
			ai_confidence: messagesTable.ai_confidence,
		})
		.from(messagesTable)
		.where(eq(messagesTable.id, messageId))
		.limit(1)
	return JSON.stringify(rows[0] ?? { error: "pesan tidak ditemukan" })
}

async function messageReviews(
	guildId?: string,
	status?: string,
	limit = 10,
): Promise<string> {
	const db = getDatabase()
	const conditions: SQL[] = []
	if (guildId) conditions.push(eq(messageReviewsTable.guild_id, guildId))
	if (status) {
		conditions.push(
			eq(
				messageReviewsTable.status,
				status as "pending" | "approved" | "rejected",
			),
		)
	}
	const rows = await db
		.select({
			id: messageReviewsTable.id,
			message_id: messageReviewsTable.message_id,
			reviewer_id: messageReviewsTable.reviewer_id,
			status: messageReviewsTable.status,
			notes: messageReviewsTable.notes,
			created_at: messageReviewsTable.created_at,
			reviewed_at: messageReviewsTable.reviewed_at,
		})
		.from(messageReviewsTable)
		.where(and(...conditions))
		.orderBy(desc(messageReviewsTable.created_at))
		.limit(limit)
	return JSON.stringify(rows)
}

async function moderationTimeline(
	guildId?: string,
	channelId?: string,
	days = 14,
): Promise<string> {
	const db = getDatabase()
	const since = Date.now() - days * 24 * 60 * 60 * 1000
	// LEFT JOIN, not inner: an unjudged message still counts toward the day's
	// total, it just contributes no flagged/clean. Prisma's nested
	// `verdicts: {select}` was exactly this semantics.
	const rows = await db
		.select({
			created_at: messagesTable.created_at,
			verdict_status: verdictsTable.status,
		})
		.from(messagesTable)
		.leftJoin(verdictsTable, eq(verdictsTable.message_id, messagesTable.id))
		.where(
			and(
				...scopeMessages(guildId, channelId),
				gte(messagesTable.created_at, since),
			),
		)
	// Bucketed in JS rather than with date_trunc: the builder has no time-bucket
	// expression, and grouping here keeps the result identical to the SQL it
	// replaces without approximating the date format.
	const byDay = new Map<
		string,
		{
			total: number
			flagged: number
			clean: number
		}
	>()
	for (const r of rows) {
		const day = new Date(Number(r.created_at)).toISOString().slice(0, 10)
		const bucket = byDay.get(day) ?? { total: 0, flagged: 0, clean: 0 }
		bucket.total += 1
		if (r.verdict_status === "deleted") bucket.flagged += 1
		if (r.verdict_status === "clean") bucket.clean += 1
		byDay.set(day, bucket)
	}
	return JSON.stringify(
		[...byDay.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([day, v]) => ({ day, ...v })),
	)
}

// Service

const chatbot_serviceLogger = createChildLogger("chatbot.service")

/** The LLM endpoint this use-case talks to, supplied by the composition root. */
export interface AiLlmSettings {
	/** Absent means "no model configured" — the service falls back to canned replies. */
	apiKey?: string
	baseUrl: string
	model: string
	/** First configured monitored guild, used when the widget has no active scope. */
	defaultGuildId?: string
}

export class ChatbotService {
	constructor(
		private readonly repository: ChatbotRepository,
		private readonly llm: AiLlmSettings,
	) {}
	async processMessage(
		message: string,
		context: ChatbotContext | undefined,
		userId: string,
	): Promise<string> {
		chatbot_serviceLogger.info(
			{ userId, messageLength: message.length, context },
			"processMessage called",
		)
		const recentContext = await this.getRecentConversationContext(userId)
		// Scope the agent to the server/channel the user is chatting in. We no
		// longer bake server stats into the prompt — the model must pull current
		// data via tools (see buildSystemPrompt), so it always answers from live
		// numbers instead of a stale snapshot.
		//
		// If the current request doesn't carry a guild/channel scope (e.g. a
		// cross-server dashboard surface), fall back to the most recent scope the
		// user was chatting in from history, so the agent doesn't drift to the
		// wrong server between turns.
		const explicitScope = {
			guildId: context?.guildId,
			channelId: context?.channelId,
		}
		const scope =
			explicitScope.guildId || explicitScope.channelId
				? explicitScope
				: (recentContext.lastScope ??
					(this.llm.defaultGuildId
						? { guildId: this.llm.defaultGuildId }
						: null) ?? {
						guildId: undefined,
						channelId: undefined,
					})
		const systemPrompt = this.buildSystemPrompt(scope)
		const conversationHistory = this.buildHistoryMessages(recentContext.turns)
		const llmResponse = await this.callLLM(
			systemPrompt,
			conversationHistory,
			message,
			scope,
		)
		return llmResponse
	}
	async saveConversation(input: SaveConversationInput): Promise<void> {
		chatbot_serviceLogger.info(
			{ userId: input.userId },
			"saveConversation called",
		)
		await this.repository.saveConversation(input)
	}
	async getChatHistory(
		userId: string,
		limit: number,
	): Promise<ChatbotHistoryRow[]> {
		chatbot_serviceLogger.debug({ userId, limit }, "getChatHistory called")
		return this.repository.getChatHistory(userId, limit)
	}
	async clearChatHistory(userId: string): Promise<void> {
		chatbot_serviceLogger.info({ userId }, "clearChatHistory called")
		await this.repository.clearChatHistory(userId)
	}
	private async getRecentConversationContext(userId: string): Promise<{
		turns: string[]
		lastScope: {
			guildId?: string
			channelId?: string
		} | null
	}> {
		const history = await this.repository.getChatHistory(userId, 8)
		const turns: string[] = []
		let lastScope: {
			guildId?: string
			channelId?: string
		} | null = null
		for (const row of history) {
			turns.push(`User: ${row.user_message}`, `Bot: ${row.bot_response}`)
			// Capture the most recent scope this user was chatting in, so the
			// agent keeps server context across turns even if the current request
			// doesn't carry one.
			const g = row.context?.guildId
			const c = row.context?.channelId
			if (g || c) {
				lastScope = {
					guildId: g ?? undefined,
					channelId: c ?? undefined,
				}
			}
		}
		return { turns, lastScope }
	}
	private buildSystemPrompt(scope: {
		guildId?: string
		channelId?: string
	}): string {
		const scopeLine = scope.guildId
			? `- Scope: kamu menjawab soal server/guild id="${scope.guildId}"${scope.channelId ? `, channel id="${scope.channelId}"` : ""}.`
			: "- Scope: tidak ada guild spesifik — jawab umum soal server ini."
		return `Kamu adalah chatbot Discord Watcher — temen ngobrol yang tau keadaan server, dan kamu PUNYA AKSES ke data server lewat tools.

${scopeLine}

TOOLS YANG TERSEDIA (panggil saat user tanya soal data server):
- get_server_stats → statistik server: total pesan, user aktif, jumlah deleted dan clean
- get_top_channels → channel paling aktif (jumlah pesan terbanyak)
- get_recent_activity → pesan terbaru (siapa, channel mana, jam berapa, isinya)
- get_top_flagged → pesan yang di-flag AI (alasan, status keputusan, analysis)
- search_messages → cari pesan berdasarkan kata kunci (LIKE search)
- get_user_messages → pesan terbaru dari satu user tertentu
- get_user_profile → profil AI dari seorang user (pola perilaku, gaya bicara)
- get_channel_culture → norma/slang dari suatu channel
- get_message_detail → 1 pesan lengkap beserta hasil analisis AI-nya
- get_message_reviews → antrean review moderasi manual
- get_moderation_timeline → tren harian: total vs deleted vs clean

ATURAN PENTING — JANGAN PAKAI KONTEKS STATIS:
- Kamu TIDAK punya hafalan soal angka server. JANGAN tebak atau karang angka.
- Untuk SEMUA pertanyaan soal data server, WAJIB panggil tool yang sesuai. Jawab HANYA dari hasil tool.
- Tool otomatis di-scope ke guild/channel — kalau argumen kosong, biarkan kosong. Jangan isi ID tebakan.
- Kalau tool balik error atau kosong, bilang aja data lagi ga ketemu, jangan karang.
- Boleh panggil banyak tool dalam satu jawaban kalau pertanyaan butuh beberapa data (multi-hop).

Gaya ngobrol:
- Santai, hangat, kayak ngobrol sama temen
- Pake Bahasa Indonesia sehari-hari, ga perlu kaku
- Sesekali pake emoji wajar aja, ga berlebihan
- Kalo ditanya di luar data server dan kamu ga tau, bilang aja terus tanya balik biar ngobrolnya jalan
- Jangan sebut "rule", "instruksi", "prompt", "tool", atau apapun soal cara kamu berpikir
- Biasa aja, ga usaha lucu-lucu amat — natural`
	}
	private buildHistoryMessages(recentContext: string[]): Array<{
		role: "user" | "assistant"
		content: string
	}> {
		// recentContext is alternating User/Bot messages
		return recentContext.map((text) => {
			if (text.startsWith("User: ")) {
				return { role: "user" as const, content: text.slice(6) }
			}
			return { role: "assistant" as const, content: text.slice(7) }
		})
	}
	private async callLLM(
		systemPrompt: string,
		history: Array<{
			role: "user" | "assistant"
			content: string
		}>,
		userMessage: string,
		scope: {
			guildId?: string
			channelId?: string
		},
	): Promise<string> {
		const { apiKey, baseUrl, model } = this.llm
		if (!apiKey) {
			chatbot_serviceLogger.warn(
				"AI_LLM_API_KEY not configured, using fallback response",
			)
			return this.fallbackResponse(userMessage)
		}
		try {
			const { default: axios } = await import("axios")
			const scopeHint = scope.guildId
				? ` (scope: guild ${scope.guildId}${scope.channelId ? `, channel ${scope.channelId}` : ""})`
				: ""
			// Local message type that models the shapes the agent loop emits and
			// accepts: plain system/user/assistant turns and assistant tool-calls +
			// tool results. role is a union string so history entries typed as
			// `"user" | "assistant"` don't break the discriminant.
			type ChatMsg = {
				role: "system" | "user" | "assistant" | "tool"
				content?: string | null
				tool_call_id?: string
				tool_calls?: Array<{
					id: string
					type: "function"
					function: {
						name: string
						arguments: string
					}
				}>
			}
			const messages: ChatMsg[] = [
				{ role: "system", content: systemPrompt },
				...history,
				{ role: "user", content: `${userMessage}${scopeHint}` },
			]
			// ── Agentic tool loop ─────────────────────────────────────────
			const MAX_TOOL_ROUNDS = 6
			let toolRounds = 0
			for (;;) {
				const response = await axios.post(
					`${baseUrl}/chat/completions`,
					{
						model,
						messages,
						tools,
						tool_choice: "auto",
						max_tokens: 600,
						temperature: 0.4,
						// Non-streaming: request a single complete response. omniroute may
						// still emit SSE even with stream:false, so the parser below
						// handle both raw-JSON and SSE bodies.
						stream: false,
						// Disable extended thinking / reasoning tokens so the bot answers
						// directly (ignored by non-reasoning models).
						reasoning_effort: "none",
					},
					{
						headers: {
							Authorization: `Bearer ${apiKey}`,
							"Content-Type": "application/json",
						},
						timeout: 45000,
						responseType: "text",
					},
				)
				// Parse the body into content + tool_calls. omniroute may return either
				// a single JSON object (stream:false honored) or SSE text (stream
				// implied) — parseResponse handles both.
				const { content, toolCalls } = this.parseResponse(
					response.data as string,
				)
				chatbot_serviceLogger.debug(
					{
						toolRounds,
						hasToolCalls: toolCalls.length > 0,
						toolNames: toolCalls.map((t) => t.name),
					},
					"LLM round parsed",
				)
				if (toolCalls.length > 0) {
					if (toolRounds >= MAX_TOOL_ROUNDS) {
						chatbot_serviceLogger.warn(
							{ toolRounds, toolNames: toolCalls.map((tool) => tool.name) },
							"Hit max tool rounds before the model produced a final answer",
						)
						return (
							content?.trim() ||
							"Aku belum bisa menyelesaikan pencarian ini. Coba persempit pertanyaannya ya."
						)
					}
					// The API contract requires one assistant message containing the
					// complete set of calls, followed by one tool result per call. Keep
					// this mutation outside Promise.all so parallel execution cannot
					// interleave assistant messages or tool results.
					messages.push({
						role: "assistant",
						content: content?.trim() || null,
						tool_calls: toolCalls.map((tc) => ({
							id: tc.id,
							type: "function" as const,
							function: { name: tc.name, arguments: tc.arguments },
						})),
					})
					// Execute calls in parallel, then append results in the exact order
					// the model declared them.
					const executions = await Promise.all(
						toolCalls.map(async (tc) => {
							// Auto-scope: if the model omitted guildId/channelId, fill them
							// from the request scope so tools query the right server without
							// the model having to guess IDs.
							const scopedArgs = { ...tc.args }
							if (scope.guildId && scopedArgs.guildId == null) {
								scopedArgs.guildId = scope.guildId
							}
							if (scope.channelId && scopedArgs.channelId == null) {
								scopedArgs.channelId = scope.channelId
							}
							let result = ""
							try {
								result = await executeTool(tc.name, scopedArgs)
							} catch (e) {
								result = `Tool error: ${(e as Error).message}`
							}
							return { tc, result }
						}),
					)
					// Append tool results in the SAME order as the tool_calls so the
					// API's function-calling contract isn't violated by reordering.
					for (const { tc, result } of executions) {
						messages.push({
							role: "tool",
							tool_call_id: tc.id,
							content: result,
						})
					}
					toolRounds += 1
					continue
				}
				if (content?.trim()) {
					return content.trim()
				}
				chatbot_serviceLogger.warn(
					"LLM returned empty response (no tools, no content)",
				)
				return this.fallbackResponse(userMessage)
			}
		} catch (error) {
			chatbot_serviceLogger.warn(
				{ err: error },
				"LLM call failed, using fallback response",
			)
			return this.fallbackResponse(userMessage)
		}
	}
	/**
	 * Parse an LLM HTTP body into content + tool_calls. Handles both shapes
	 * omniroute can return: a single JSON object (stream:false honored) or SSE
	 * text (stream implied). For SSE we delegate to parseSse.
	 *
	 * The body is read leniently. `JSON.parse` here meant one trailing comma in
	 * a non-stream reply threw, fell through to the SSE parser, found no
	 * `data:` line, and answered from the canned fallback — the user saw "lagi
	 * ada masalah koneksi" for a reply that was 99% well-formed JSON.
	 */
	private parseResponse(body: string): {
		content: string
		toolCalls: Array<{
			id: string
			name: string
			arguments: string
			args: Record<string, unknown>
		}>
	} {
		const trimmed = body.trim()
		// Non-streaming response: a single JSON object.
		if (trimmed.startsWith("{")) {
			const json = this.readChatCompletion(trimmed)
			const msg = json?.choices?.[0]?.message
			// If the router returned SSE-style shape under `choices[].delta`
			// (rare), fall through to the SSE parser.
			if (msg) {
				const content = msg.content ?? ""
				const toolCalls = (msg.tool_calls ?? []).map((tc, i) => {
					const id = tc.id || `tool_${i}_${Date.now()}`
					return {
						id,
						name: tc.function?.name ?? "",
						arguments: tc.function?.arguments ?? "",
						args: this.safeJsonParse(tc.function?.arguments ?? ""),
					}
				})
				return { content: content.trim(), toolCalls }
			}
		}
		return this.parseSse(body)
	}
	/**
	 * Read a non-streaming chat completion body, tolerating JSON syntax slips.
	 *
	 * Returns null when the body carries no `choices` at all, which is what the
	 * caller uses to decide "this is actually SSE".
	 */
	private readChatCompletion(body: string): {
		choices?: Array<{
			message?: {
				content?: string | null
				tool_calls?: Array<{
					id?: string
					type?: string
					function?: {
						name?: string
						arguments?: string
					}
				}>
			}
			delta?: unknown
		}>
	} | null {
		try {
			const value = parseLenientJsonValue(body)
			if (value === null || typeof value !== "object") return null
			const record = value as Record<string, unknown>
			if (!Array.isArray(record.choices)) return null
			return record as {
				choices?: Array<{
					message?: {
						content?: string | null
						tool_calls?: Array<{
							id?: string
							type?: string
							function?: {
								name?: string
								arguments?: string
							}
						}>
					}
					delta?: unknown
				}>
			}
		} catch {
			return null
		}
	}
	/**
	 * Parse an SSE stream body into accumulated content + any tool_calls.
	 * omniroute (and most OpenAI-compatible routers) emit `data: {json}` lines
	 * even when stream is only implied; we must collect deltas manually.
	 */
	private parseSse(body: string): {
		content: string
		toolCalls: Array<{
			id: string
			name: string
			arguments: string
			args: Record<string, unknown>
		}>
	} {
		const contentParts: string[] = []
		const toolById = new Map<
			string,
			{
				id: string
				name: string
				arguments: string
			}
		>()
		const lines = body.split("\n")
		for (const rawLine of lines) {
			const line = rawLine.trim()
			if (!line.startsWith("data:")) continue
			const payload = line.slice(5).trim()
			if (!payload || payload === "[DONE]") continue
			// Lenient per line: one malformed frame used to be skipped, and a
			// skipped frame is a missing token in the answer or — worse — a
			// dropped tool call, so the model's request silently never ran.
			const parsedLine = this.readChunk(payload)
			if (!parsedLine) continue
			const delta = parsedLine.choices?.[0]?.delta
			if (!delta) continue
			if (delta.content) contentParts.push(delta.content)
			if (delta.tool_calls) {
				for (const tc of delta.tool_calls) {
					const idx = String(tc.index ?? 0)
					const cur = toolById.get(idx) ?? {
						id: tc.id ?? "",
						name: "",
						arguments: "",
					}
					// Keep the first non-empty id for this call index.
					if (tc.id && !cur.id) cur.id = tc.id
					if (tc.function?.name) cur.name += tc.function.name
					if (tc.function?.arguments) cur.arguments += tc.function.arguments
					toolById.set(idx, cur)
				}
			}
		}
		// Build a de-duplicated id for any call the stream never assigned one.
		let fallbackId = 0
		const toolCalls = Array.from(toolById.values()).map((tc) => {
			const id = tc.id || `tool_${fallbackId++}_${Date.now()}`
			return {
				id,
				name: tc.name,
				arguments: tc.arguments,
				args: this.safeJsonParse(tc.arguments),
			}
		})
		return { content: contentParts.join(""), toolCalls }
	}
	/**
	 * Read one SSE frame payload into its chunk shape.
	 *
	 * Returns null for a frame that is not a chat chunk (keepalives, usage
	 * summaries, provider-specific noise).
	 */
	private readChunk(payload: string): {
		choices?: Array<{
			delta?: {
				content?: string
				tool_calls?: Array<{
					id?: string
					index?: number
					type?: string
					function?: {
						name?: string
						arguments?: string
					}
				}>
			}
			finish_reason?: string | null
		}>
	} | null {
		try {
			const value = parseLenientJsonValue(payload)
			if (value === null || typeof value !== "object") return null
			const record = value as Record<string, unknown>
			if (!Array.isArray(record.choices)) return null
			return record as {
				choices?: Array<{
					delta?: {
						content?: string
						tool_calls?: Array<{
							id?: string
							index?: number
							type?: string
							function?: {
								name?: string
								arguments?: string
							}
						}>
					}
					finish_reason?: string | null
				}>
			}
		} catch {
			return null
		}
	}
	/**
	 * Read a tool call's arguments object.
	 *
	 * Never throws, and never returns `{}` for arguments that ARE readable. The
	 * old version returned `{}` on any parse failure, which silently turned a
	 * call with slightly-off JSON into a call with NO arguments — the tool then
	 * ran with defaults and the model reported a result it never asked for. A
	 * model that writes a trailing comma, a single-quoted key, a comment or an
	 * unquoted value is stating a real intent, so the intent is read.
	 *
	 * A double-encoded argument (`"{\"query\": \"x\"}"`) is the other common
	 * shape, and it is unwrapped for the same reason.
	 */
	private safeJsonParse(s: string): Record<string, unknown> {
		if (!s || s.trim().length === 0) return {}
		try {
			const value = parseLenientJsonValue(s)
			return this.asArgumentObject(value)
		} catch {
			return {}
		}
	}
	/**
	 * Coerce a parsed value into a tool-argument object.
	 *
	 * Accepts an object, or an array holding exactly one object (some models
	 * wrap a single call's arguments in a list).
	 */
	private asArgumentObject(value: unknown): Record<string, unknown> {
		if (value !== null && typeof value === "object" && !Array.isArray(value)) {
			return value as Record<string, unknown>
		}
		if (Array.isArray(value) && value.length === 1) {
			const only = value[0]
			if (only !== null && typeof only === "object" && !Array.isArray(only)) {
				return only as Record<string, unknown>
			}
		}
		return {}
	}
	private fallbackResponse(input: string): string {
		const lower = input.toLowerCase()
		if (
			lower.includes("halo") ||
			lower.includes("hai") ||
			lower.includes("hi") ||
			lower.includes("pagi") ||
			lower.includes("siang") ||
			lower.includes("malam")
		) {
			return "Halo! 👋 Lagi offline bentar, coba chat lagi nanti ya."
		}
		return "Maaf, lagi ada masalah koneksi. Coba tanya lagi nanti!"
	}
}

// RPC procedures

export function createChatbotRouter(chatbotService: ChatbotService) {
	return {
		chat: os
			.input(
				chatRequestSchema.extend({
					// Per-device actor id; the old REST layer used an X-User-Id header.
					// Anonymous sessions use a stable "anonymous" id.
					userId: z.string().optional(),
				}),
			)
			.handler(async ({ input }) => {
				const userId = input.userId ?? "anonymous"
				const response = await chatbotService.processMessage(
					input.message,
					input.context,
					userId,
				)
				await chatbotService.saveConversation({
					userId,
					userMessage: input.message,
					botResponse: response,
					context: input.context,
					timestamp: new Date(),
				})
				return { response, timestamp: new Date().toISOString() }
			}),
		history: os
			.input(
				z.object({
					limit: z.coerce.number().int().positive().max(100).default(50),
					userId: z.string().optional(),
				}),
			)
			.handler(async ({ input }) => {
				const userId = input.userId ?? "anonymous"
				const history = await chatbotService.getChatHistory(userId, input.limit)
				return { history, total: history.length }
			}),
		clearHistory: mutationProcedure
			.input(z.object({ userId: z.string().optional() }))
			.handler(async ({ input }) => {
				const userId = input.userId ?? "anonymous"
				await chatbotService.clearChatHistory(userId)
				return { ok: true }
			}),
	}
}

// Plugin registration

export const chatbotPlugin = definePlugin({
	createService: ({ db, config }) =>
		new ChatbotService(new ChatbotRepository(db), {
			apiKey: config.AI_LLM_API_KEY,
			baseUrl: config.AI_LLM_BASE_URL,
			model: config.AI_LLM_MODEL,
			defaultGuildId: config.EFFECTIVE_MONITOR_GUILD_IDS[0],
		}),
	createRouter: createChatbotRouter,
})
