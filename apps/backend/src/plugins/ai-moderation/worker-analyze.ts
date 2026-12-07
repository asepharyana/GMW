/** ai-moderation worker analysis: build the prompt, call both model lanes. */

import type { PoolClient } from "pg"
import { config } from "../../core/config/index.js"
import { createChildLogger } from "../../core/logger/index.js"
import {
	escapeMessageBody,
	escapeXmlAttr,
	extractPromptAuthor,
	formatChannelContextForPrompt,
	formatLinkEvidenceForPrompt,
} from "../message-capture/index.js"
import { holdsExemptRole } from "./eligibility.js"
import {
	type AttachmentMediaInput,
	extractMediaItems,
	isVisionCapable,
	linkedImageUrls,
	type MediaItem,
} from "./fingerprint.js"
import {
	mergeAnalysisResults,
	type ParseBatchResult,
	type ParsedVerdict,
	parseVerdicts,
} from "./parser.js"
import {
	buildSystemPrompt,
	HISTORY_RULES,
	NICKNAME_SYSTEM_PROMPT,
} from "./policy.js"
import { logBatchResult, logLlmDone, traceId } from "./tracing.js"
import {
	generateVisionDescription,
	loadContextHistorySafely,
	nicknameCleanVerdict,
	nicknameFingerprint,
} from "./vision.js"
import { type ClaimedMessage, isoFromEpoch } from "./worker-config.js"
import type { ModerationWorker } from "./worker-context.js"

const workerLog = createChildLogger("ai-moderation")

export async function analyze(
	ctx: ModerationWorker,
	messages: ClaimedMessage[],
): Promise<{
	result: ParseBatchResult
	llmMs: number
}> {
	const started = Date.now()
	// Wait for both lanes even on failure so a retry cannot overlap an old call.
	const [messageLane, nicknameLane] = await Promise.allSettled([
		analyzeMessages(ctx, messages),
		analyzeNicknames(ctx, messages),
	])
	if (messageLane.status === "rejected") throw messageLane.reason
	if (nicknameLane.status === "rejected") throw nicknameLane.reason
	return {
		result: mergeAnalysisResults(messageLane.value.result, nicknameLane.value),
		llmMs: Date.now() - started,
	}
}

export async function analyzeNicknames(
	ctx: ModerationWorker,
	messages: ClaimedMessage[],
): Promise<ParseBatchResult> {
	const verdicts: ParsedVerdict[] = []
	const groups = new Map<
		string,
		{
			cacheKey: string
			fingerprint: string
			names: {
				username: string | null
				globalName: string | null
				nickname: string | null
			}
			messages: ClaimedMessage[]
		}
	>()
	for (const m of messages) {
		if (
			holdsExemptRole({
				id: m.id,
				guild_id: m.guildId,
				channel_id: m.channelId,
				user_id: m.authorId,
				metadata: m.metadata,
			})
		) {
			verdicts.push(
				nicknameCleanVerdict(
					m.id,
					"Pemeriksaan nickname dilewati: administrator atau role pengecualian.",
				),
			)
			continue
		}
		const author = extractPromptAuthor(m.authorId, m.metadata)
		const names = {
			username: author.username ?? m.username,
			globalName: author.globalName,
			nickname: author.serverName,
		}
		if (!Object.values(names).some(Boolean)) {
			verdicts.push(
				nicknameCleanVerdict(
					m.id,
					"Nama tidak tersedia; tidak ada nama yang dinilai.",
				),
			)
			continue
		}
		const cacheKey = nicknameFingerprint([m.guildId, m.authorId])
		// All name fields are judged, so each one participates in invalidation.
		// Policy/model changes must not reuse an obsolete decision either.
		const fingerprint = nicknameFingerprint([
			names,
			NICKNAME_SYSTEM_PROMPT,
			ctx.llm.modelLabel ?? config.AI_LLM_MODEL,
		])
		const key = `${cacheKey}:${fingerprint}`
		const existing = groups.get(key)
		if (existing) existing.messages.push(m)
		else groups.set(key, { cacheKey, fingerprint, names, messages: [m] })
	}
	const pending = [...groups.values()]
	const cold = pending.filter(
		(g) => ctx.nicknameCache.get(g.cacheKey)?.fingerprint !== g.fingerprint,
	)
	if (cold.length > 0) {
		try {
			const { rows } = await ctx.pool.query<{
				member_key: string
				fingerprint: string
				verdict: unknown
			}>(
				"SELECT member_key, fingerprint, verdict FROM nickname_analysis_cache WHERE member_key = ANY($1::text[])",
				[[...new Set(cold.map((g) => g.cacheKey))]],
			)
			for (const row of rows) {
				const group = groups.get(`${row.member_key}:${row.fingerprint}`)
				if (!group || !row.verdict || typeof row.verdict !== "object") continue
				const id = group.messages[0].id
				const parsed = parseVerdicts(
					JSON.stringify({ results: [{ ...row.verdict, message_id: id }] }),
					[id],
					1,
				)
				const verdict = parsed.verdicts[0]
				if (verdict && verdict.status !== "error")
					ctx.nicknameCache.set(row.member_key, {
						fingerprint: row.fingerprint,
						verdict,
					})
			}
		} catch (err) {
			workerLog.warn(
				{ err },
				"Nickname cache read failed; checking uncached names",
			)
		}
	}
	const misses = pending.filter((group) => {
		const hit = ctx.nicknameCache.get(group.cacheKey)
		if (!hit || hit.fingerprint !== group.fingerprint) return true
		for (const m of group.messages)
			verdicts.push({ ...hit.verdict, messageId: m.id })
		return false
	})
	workerLog.debug(
		{
			skipped: verdicts.length,
			uniqueNames: pending.length,
			misses: misses.length,
		},
		"Nickname cache lookup completed",
	)
	if (misses.length === 0) return { verdicts, missing: [], batchFailed: false }
	const body = misses
		.map(
			(g) =>
				`<nickname message_id="${escapeXmlAttr(g.messages[0].id)}">${escapeMessageBody(JSON.stringify(g.names))}</nickname>`,
		)
		.join("\n")
	const raw = await ctx.llm.complete({
		system: NICKNAME_SYSTEM_PROMPT,
		user: `Analisis nama berikut. Kembalikan satu results per message_id.\n${body}`,
		timeoutMs: ctx.config.llmTimeoutMs,
	})
	const parsed = parseVerdicts(
		raw,
		misses.map((g) => g.messages[0].id),
		Math.max(...messages.map((m) => m.attempts)),
	)
	const byId = new Map(parsed.verdicts.map((v) => [v.messageId, v]))
	const missing: string[] = []
	for (const group of misses) {
		const verdict = byId.get(group.messages[0].id)
		if (!verdict) {
			missing.push(...group.messages.map((m) => m.id))
			continue
		}
		for (const m of group.messages)
			verdicts.push({ ...verdict, messageId: m.id })
		// Errors/missing outputs are retried, never cached as a judgement.
		if (verdict.status === "error" || parsed.batchFailed) continue
		ctx.nicknameCache.set(group.cacheKey, {
			fingerprint: group.fingerprint,
			verdict,
		})
		try {
			await ctx.pool.query(
				`INSERT INTO nickname_analysis_cache (member_key, fingerprint, verdict, resolved_at)
				 VALUES ($1, $2, $3::jsonb, $4)
				 ON CONFLICT (member_key) DO UPDATE SET fingerprint = EXCLUDED.fingerprint,
				 verdict = EXCLUDED.verdict, resolved_at = EXCLUDED.resolved_at`,
				[
					group.cacheKey,
					group.fingerprint,
					JSON.stringify(verdict),
					Date.now(),
				],
			)
		} catch (err) {
			workerLog.warn(
				{ err },
				"Nickname cache write failed; result retained in memory",
			)
		}
	}
	return {
		verdicts,
		missing,
		batchFailed: parsed.batchFailed,
		batchError: parsed.batchError,
	}
}

export async function analyzeMessages(
	ctx: ModerationWorker,
	messages: ClaimedMessage[],
): Promise<{
	result: ParseBatchResult
	/** Wall-clock of the moderation call, for `verdicts.duration_ms`. */
	llmMs: number
}> {
	// Sticker and custom emoji count as media. They are not attachment rows,
	// so `hasMedia` from the claim query is false for a message that is
	// nothing but a sticker — and the vision pre-pass was gated on `hasMedia`,
	// so those messages reached the moderator with no visual evidence.
	const hasMedia = messages.some(
		(m) =>
			m.hasMedia || extractMediaItems([], m.metadata, m.content).length > 0,
	)
	// NOTE: the system prompt is built LAST, after vision descriptions and
	// the conversation history resolve. It has to be, because whether it
	// carries the HISTORY_RULES block depends on whether history actually
	// produced something. Building it up here — the obvious spot —
	// hard-codes `history: false` for every batch, and the
	// <conversation_history> then arrives in the user turn with nothing in
	// the system prompt explaining how to read it.
	//
	// Descriptions are resolved BEFORE the prompt is assembled. The previous
	// version called the vision model inside the .map() and then dropped the
	// result on the floor — the variable was never interpolated into the
	// template, so image messages reached the model with no description at
	// all and the whole feature was inert. It also had to be awaited: the
	// call is async, and an un-awaited promise stringifies to "[object
	// Promise]" in a template literal.
	//
	// All descriptions for the batch are fetched concurrently rather than one
	// at a time, so a batch of ten images does not pay the vision latency ten
	// times over. A failure for one message is contained: the description is
	// empty and that message is still judged on its text.
	const visionById = new Map<string, string>()
	const mediaItemsByMsgId = new Map<string, readonly MediaItem[]>()
	const unsupportedByMsgId = new Map<string, number>()
	if (hasMedia) {
		const mediaMessages = messages.filter((m) => m.hasMedia)
		let attachmentsByMsgId:
			| Map<
					string,
					Array<{
						discord_url: string | null
						type: string | null
						filename: string | null
						size: number | null
					}>
			  >
			| undefined
		try {
			const { rows } = await ctx.pool.query<{
				message_id: string
				discord_url: string | null
				type: string | null
				filename: string | null
				size: number | null
			}>(
				`SELECT message_id, discord_url, type, filename, size
             FROM attachments
            WHERE message_id = ANY($1::text[])`,
				[mediaMessages.map((m) => m.id)],
			)
			attachmentsByMsgId = new Map()
			for (const row of rows) {
				let list = attachmentsByMsgId.get(row.message_id)
				if (!list) {
					list = []
					attachmentsByMsgId.set(row.message_id, list)
				}
				list.push({
					discord_url: row.discord_url,
					type: row.type,
					filename: row.filename,
					size: row.size,
				})
			}
		} catch (err) {
			workerLog.warn(
				{ err },
				"failed to pre-fetch batch attachments; falling back to per-message queries",
			)
		}
		for (const m of messages) {
			// A failed batch fetch must really fall back, rather than silently
			// treating the message's attachments as an empty list.
			const attachments = attachmentsByMsgId
				? (attachmentsByMsgId.get(m.id) ?? [])
				: (
						await ctx.pool.query<AttachmentMediaInput>(
							"SELECT discord_url, type, filename, size FROM attachments WHERE message_id = $1",
							[m.id],
						)
					).rows
			const unsupported = attachments.filter(
				(a) => !a.discord_url || !isVisionCapable(a.type, a.discord_url),
			).length
			if (unsupported > 0) unsupportedByMsgId.set(m.id, unsupported)
			const items = extractMediaItems(attachments, m.metadata, m.content)
			if (items.length > 0) mediaItemsByMsgId.set(m.id, items)
		}
		// Coalesce cache misses before reserving a slot. The limiter is shared
		// by all images, so multi-image messages cannot multiply concurrency.
		const described = await Promise.all(
			messages.map(async (m) => {
				const items = mediaItemsByMsgId.get(m.id)
				if (!items?.length) return [m.id, ""] as const
				return [
					m.id,
					await generateVisionDescription(
						ctx.pool,
						m,
						ctx.config.visionTimeoutMs,
						ctx.vision,
						items,
						ctx.mediaVisionCache,
						ctx.visionLimit,
					),
				] as const
			}),
		)
		for (const [id, desc] of described) {
			if (desc) visionById.set(id, desc)
		}
	}
	// Cache observations, never decisions: identical media can accompany
	// different text, names, channel policies, and conversation histories.
	const judgeMessages = messages
	// Recent predecessors, loaded before the prompt is built so the block can
	// be part of it. One query for the batch; a failure here must not park the
	// messages, so it degrades to no history rather than throwing.
	const historyBlock = await loadContextHistorySafely(
		ctx.pool,
		judgeMessages,
		ctx.config.contextWindow,
	)
	// Built AFTER history so `history` reflects reality. See the note at the
	// top of this method for why the obvious earlier spot is the wrong one.
	const system = buildSystemPrompt({
		mode: hasMedia ? "mixed" : "text",
		history: historyBlock.length > 0,
	})
	const body = judgeMessages
		.map((m) => {
			// Stable identity preserves conversation attribution without exposing names.
			const who = m.authorId
			const vision = visionById.get(m.id) ?? ""
			// Media that could not be described must SAY SO. Left as an empty
			// string the model saw only "[Attachment: x.png]" and answered
			// "tidak ada indikasi pelanggaran" — a confident verdict about an
			// image nobody had read. In production the vision alias had no
			// credentials behind it, so EVERY image took that path.
			const unsupported = unsupportedByMsgId.get(m.id) ?? 0
			const unavailable = Array.from(
				{ length: unsupported },
				(_, i) =>
					`<media_item index="unsupported-${i + 1}" unavailable="true">Lampiran tidak didukung (termasuk video); isinya belum dianalisis.</media_item>`,
			).join("\n")
			const mediaBlock = vision
				? `<media_analysis>\n${vision}\n${unavailable}\n</media_analysis>`
				: mediaItemsByMsgId.has(m.id) || unsupported > 0 || m.hasMedia
					? `<media_analysis unavailable="true">Lampiran TIDAK BISA DIBACA; isinya tidak diketahui.\n${unavailable}</media_analysis>`
					: ""
			// The link and its resolved preview, as ONE block. Without this the
			// model saw the `t.co` wrapper and nothing else: it invented a
			// verdict from the domain, and an embedder message (`content: ""`)
			// was reported as an empty message.
			const links = formatLinkEvidenceForPrompt(m.content, m.metadata)
			// NOTE: only the CONTENT is sanitised. The id/author/ts attributes are
			// structured data we generate, and passing the id through
			// sanitizeAiContent would wrap it in <![CDATA[…]]> — which breaks the
			// `<message id="…">` tag the model must echo back, and made the
			// requested-id extraction below find nothing. Message ids are Discord
			// snowflakes (digits only), so they carry no injection risk; author
			// names are user-controlled and therefore escaped with XML entities
			// only, without the CDATA wrapper.
			//
			// The channel's own name/topic/thread ride along as attributes for the
			// same reason: without them the model is asked whether a message suits
			// this channel while never being told what the channel is for. That is
			// what produced a deleted invite-link "unrelated to the channel's topic"
			// verdict in a channel whose topic IS sharing external communities.
			// Empty string on a row captured before these existed, so the tag
			// degrades to exactly what it was.
			const place = formatChannelContextForPrompt(m.metadata)
			return (
				`<message id="${m.id}" author="${escapeXmlAttr(who)}" ` +
				`ts="${isoFromEpoch(m.createdAt)}"${place}>\n${mediaBlock}` +
				`${escapeMessageBody(m.content)}\n${links}\n</message>`
			)
		})
		.join("\n")
	const allVerdicts: ParsedVerdict[] = []
	let llmMs = 0
	let missingIds: string[] = []
	let batchFailed = false
	let batchError: string | undefined
	if (judgeMessages.length > 0) {
		const requestedIds = judgeMessages.map((m) => m.id)
		const userPrompt =
			`Analisis ${judgeMessages.length} pesan berikut dan kembalikan JSON ` +
			`dengan satu entri per message_id di dalam field results.\n\n` +
			(historyBlock ? `${historyBlock}\n\n` : "") +
			`${body}`
		const llmStart = Date.now()
		const raw = await ctx.llm.complete({
			system,
			user: userPrompt,
			timeoutMs: ctx.config.llmTimeoutMs,
		})
		llmMs = Date.now() - llmStart
		const trace = traceId(judgeMessages[0].id)
		logLlmDone({
			trace,
			batchSize: judgeMessages.length,
			model: ctx.llm.modelLabel ?? "unknown",
			durationMs: llmMs,
			promptChars: system.length + userPrompt.length,
			completionChars: raw.length,
			streamed: true,
			content: raw,
			ids: judgeMessages.map((m) => traceId(m.id)),
		})
		const parseStart = Date.now()
		const attempt = Math.max(...judgeMessages.map((m) => m.attempts))
		const parsed = parseVerdicts(raw, requestedIds, attempt)
		missingIds = parsed.missing
		batchFailed = parsed.batchFailed ?? false
		batchError = parsed.batchError
		logBatchResult({
			trace,
			requested: requestedIds.length,
			ok: parsed.verdicts.length,
			errored: parsed.verdicts.filter((v) => v.status === "error").length,
			missing: parsed.missing.length,
			batchFailed: parsed.batchFailed,
			batchError: parsed.batchError,
			durationMs: Date.now() - parseStart,
		})
		for (const v of parsed.verdicts) {
			const message = judgeMessages.find((m) => m.id === v.messageId)
			const vision = visionById.get(v.messageId) ?? ""
			const incomplete =
				(unsupportedByMsgId.get(v.messageId) ?? 0) > 0 ||
				vision.includes('unavailable="true"') ||
				(!vision && (message?.hasMedia || mediaItemsByMsgId.has(v.messageId)))
			v.flags = v.flags.filter(
				(flag) =>
					flag !== "media_partial" &&
					flag !== "media_unavailable" &&
					flag !== "linked_media_analyzed",
			)
			if (
				vision &&
				!incomplete &&
				message &&
				linkedImageUrls(message.content, message.metadata).length > 0
			) {
				v.flags = v.flags.filter((flag) => flag !== "link_preview_unavailable")
				v.flags.push("linked_media_analyzed")
			}
			if (incomplete) {
				v.flags.push("media_unavailable")
				if (vision) v.flags.push("media_partial")
			}
			allVerdicts.push(v)
		}
	}
	return {
		result: {
			verdicts: allVerdicts,
			missing: missingIds,
			batchFailed,
			batchError,
		},
		llmMs,
	}
}
/**
 * Write verdicts and transition state, in ONE transaction.
 *
 * The verdict row must be visible before `ai_status='analyzed'`. Both
 * statements therefore share a transaction.
 *
 * This used to be enforced by a deferred constraint trigger
 * (`messages_analyzed_has_verdict`), removed in migration 0028 because Prisma
 * cannot represent triggers. The invariant is now asserted here instead —
 * same transaction, so a violation aborts rather than half-writing.
 */
