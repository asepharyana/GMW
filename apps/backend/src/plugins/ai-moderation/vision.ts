/** ai-moderation vision pass: describe media before the batch is judged. */

import { createHash } from "node:crypto"
import { streamText } from "ai"
import pLimit from "p-limit"
import type { Pool } from "pg"
import { createAiLanguageModel } from "../../core/ai/provider.js"
import { config } from "../../core/config/index.js"
import { createChildLogger } from "../../core/logger/index.js"

const workerLog = createChildLogger("ai-moderation")

import { coerceText, parseLenientJson } from "../../core/utils/lenientJson.js"
import {
	escapeMessageBody,
	escapeXmlAttr,
	extractMessageMediaEvidence,
} from "../message-capture/index.js"
import { extractMediaItems, type MediaItem } from "./fingerprint.js"
import {
	createDefaultVisionGateway,
	type LlmGateway,
	type LlmRequest,
} from "./llm.js"
import type { ParsedVerdict } from "./parser.js"
import { POLICY_VERSION } from "./policy.js"
import {
	MediaVisionCacheService,
	type VisionCacheEntry,
} from "./vision-cache.js"
import {
	type ClaimedMessage,
	isoFromEpoch,
	VISION_SYSTEM_PROMPT,
} from "./worker-config.js"

export function stickerAndEmojiUrls(metadata: string | null): string[] {
	if (!metadata) return []
	const { stickers, customEmojis } = extractMessageMediaEvidence(metadata)
	const urls: string[] = []
	const seen = new Set<string>()
	for (const u of [
		...stickers.map((s) => s.url),
		...customEmojis.map((e) => e.url),
	]) {
		if (!u || seen.has(u)) continue
		seen.add(u)
		urls.push(u)
	}
	return urls
}

/**
 * Describe ONE image, retrying once on failure.
 *
 * The provider SDK downloads the image itself, and a Discord CDN URL fails
 * transiently often enough to matter: a single `fetch failed` on one
 * attachment cost a real message its description in production, and an
 * undescribed image was then judged as if it were clean. The URL is signed and
 * short-lived, so retrying the same URL a moment later is the right move.
 *
 * Only ONE retry: a genuinely dead URL (expired signature, deleted message)
 * must not hold the batch open, and the caller still degrades to the explicit
 * `unavailable` marker.
 */
async function describeWithRetry(
	vision: LlmGateway,
	item: MediaItem,
	timeoutMs: number,
): Promise<string> {
	const req: LlmRequest = {
		system: VISION_SYSTEM_PROMPT,
		user: "Deskripsikan 1 gambar berikut.",
		images: [{ url: item.url }],
		timeoutMs,
	}
	try {
		return await vision.complete(req)
	} catch (first) {
		workerLog.warn(
			{ url: item.url, error: String(first) },
			"vision description failed — retrying once",
		)
		await new Promise((r) => setTimeout(r, 750))
	}
	try {
		return await vision.complete(req)
	} catch (second) {
		// Give up on THIS image only. Before this, one dead URL rejected the
		// whole batch and every other image in the message lost its
		// description too. An empty string here makes the caller render the
		// explicit `unavailable` marker for this attachment and nothing more.
		workerLog.warn(
			{ url: item.url, error: String(second) },
			"vision description failed twice — image left undescribed",
		)
		return ""
	}
}

/**
 * Describe a set of images, skipping ones already described.
 *
 * Cache keys identify the exact media URL, ignoring only Discord's expiring
 * signatures. Separate uploads are analyzed separately: metadata is not proof
 * that their image bytes match.
 *
 * It exists because the fan-out is per MESSAGE, not per image. A bot that
 * re-posts one sticker every few seconds, or a pack a guild uses all day,
 * otherwise pays a full vision call per message for an image already
 * described — the most repeated, least informative spend in the pipeline. A
 * miss is not cached, so a transient vision failure is retried rather than
 * pinned as "this image has no description".
 */
export async function describeMediaItems(
	vision: LlmGateway,
	items: readonly MediaItem[],
	timeoutMs: number,
	cacheService: MediaVisionCacheService,
	limit: ReturnType<typeof pLimit> = pLimit(1),
): Promise<string> {
	if (items.length === 0) return ""
	const fingerprints = items.map((i) => i.fingerprint)
	const cached = await cacheService.getMany(fingerprints)
	const pending = items.filter((i) => !cached.has(i.fingerprint))
	if (pending.length > 0) {
		const uniqueByFp = new Map<string, MediaItem>()
		for (const p of pending) {
			if (!uniqueByFp.has(p.fingerprint)) {
				uniqueByFp.set(p.fingerprint, p)
			}
		}
		const uniqueList = Array.from(uniqueByFp.values())
		const newEntries: VisionCacheEntry[] = []
		await Promise.all(
			uniqueList.map(async (item) => {
				const rendered = await cacheService.coalesce(
					item.fingerprint,
					async () => {
						const doubleCheck = cacheService.get(item.fingerprint)
						if (doubleCheck) {
							cached.set(item.fingerprint, doubleCheck)
							return doubleCheck
						}
						const description = await limit(() =>
							describeWithRetry(vision, item, timeoutMs),
						)
						const text = description.trim()
						if (text.length > 0) {
							const perImage = splitVisionDescriptions(text, 1)
							const line = perImage[0] ?? text
							const rendered = `\n[Media description: ${line}]\n`
							cached.set(item.fingerprint, rendered)
							newEntries.push({
								fingerprint: item.fingerprint,
								description: rendered,
							})
							return rendered
						}
						return ""
					},
				)
				// Every waiter needs the shared result in its own local map.
				if (rendered) cached.set(item.fingerprint, rendered)
			}),
		)
		if (newEntries.length > 0) {
			await cacheService.setMany(newEntries)
		}
	}
	const parts: string[] = []
	const seen = new Set<string>()
	for (const item of items) {
		if (seen.has(item.fingerprint)) continue
		seen.add(item.fingerprint)
		const desc = cached.get(item.fingerprint)
		parts.push(
			desc
				? `<media_item index="${parts.length + 1}">${escapeMessageBody(desc)}</media_item>`
				: `<media_item index="${parts.length + 1}" unavailable="true">Lampiran TIDAK BISA DIBACA.</media_item>`,
		)
	}
	// Preserve the whole-message unavailable branch when no image was read.
	return items.some((item) => cached.has(item.fingerprint))
		? parts.join("\n")
		: ""
}

/**
 * Split a vision reply into one description per image.
 *
 * The prompt asks for a JSON array of strings. Tolerates prose, markdown
 * fences and a malformed array, because a single bracket of preamble should not
 * cost the whole batch its descriptions. Returns fewer entries than `count`
 * when the reply cannot be split, and the caller then treats the reply as one
 * shared description rather than attributing it to the wrong image.
 */
function splitVisionDescriptions(raw: string, _count: number): string[] {
	const trimmed = raw.trim()
	const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed)
	const candidate = fenced?.[1] ?? trimmed
	if (candidate.startsWith("[")) {
		// Lenient: a trailing comma or single-quoted string in a list of image
		// descriptions used to discard every description in the reply.
		const parsed = parseLenientJson(candidate).value
		if (Array.isArray(parsed)) {
			const strings = parsed
				.map((v) => coerceText(v))
				.filter((v) => v.length > 0)
			if (strings.length > 0) return strings
		}
	}
	// Not a JSON array. If there is exactly one image there is nothing to split,
	// and if there are many, attributing the whole reply to each would be a
	// fabrication — so one entry is returned and the caller shares it.
	return [trimmed]
}

export async function generateVisionDescription(
	pool: Pool,
	message: ClaimedMessage,
	visionTimeoutMs: number,
	visionGateway?: LlmGateway,
	preloaded?:
		| readonly MediaItem[]
		| ReadonlyArray<{
				discord_url: string | null
				type?: string | null
				filename?: string | null
				size?: number | null
		  }>,
	cacheService?: MediaVisionCacheService,
	limit?: ReturnType<typeof pLimit>,
): Promise<string> {
	try {
		let vision = visionGateway
		if (!vision) {
			vision = createDefaultVisionGateway()
		}
		let items: readonly MediaItem[]
		if (preloaded && preloaded.length > 0 && "fingerprint" in preloaded[0]) {
			items = preloaded as readonly MediaItem[]
		} else {
			const attachmentRows =
				(preloaded as
					| ReadonlyArray<{
							discord_url: string | null
							type?: string | null
							filename?: string | null
							size?: number | null
					  }>
					| undefined) ??
				(
					await pool.query<{
						discord_url: string | null
						type: string | null
						filename: string | null
						size: number | null
					}>(
						`SELECT discord_url, type, filename, size
						   FROM attachments
						  WHERE message_id = $1`,
						[message.id],
					)
				).rows
			items = extractMediaItems(
				attachmentRows,
				message.metadata,
				message.content,
			)
		}
		if (!items.length) return ""
		const cache = cacheService ?? new MediaVisionCacheService(pool)
		return await describeMediaItems(
			vision,
			items,
			visionTimeoutMs,
			cache,
			limit,
		)
	} catch (e) {
		workerLog.warn(
			{ messageId: message.id, error: String(e) },
			"Failed to generate vision description — analyzing on text only",
		)
		return ""
	}
}

/**
 * Test seam for the vision pass.
 *
 * `generateVisionDescription` reads config and the vision gateway through
 * dynamic imports, which is right for production but leaves the description
 * itself untestable. This exposes the same code path with both injected.
 */
export async function generateVisionDescriptionForTest(
	pool: Pool,
	message: ClaimedMessage,
	vision: LlmGateway,
	visionTimeoutMs = 120000,
): Promise<string> {
	return generateVisionDescription(pool, message, visionTimeoutMs, vision)
}

/**
 * Test seam for the per-image description path.
 *
 * Exposes `describeMediaItems` with the gateway and cache injected, so the
 * retry behaviour is testable without a database or a real model.
 */
export async function describeMediaForTest(
	vision: LlmGateway,
	items: readonly MediaItem[],
	timeoutMs: number,
	cacheService: MediaVisionCacheService,
): Promise<string> {
	return describeMediaItems(vision, items, timeoutMs, cacheService)
}

/** One message from the recent past, as the prompt's history block. */
type HistoryMessage = {
	id: string
	channelId: string
	threadId: string | null
	createdAt: number
	authorId: string
	username: string | null
	content: string
	/** Whether this row is itself in the batch being judged, not history. */
	inBatch: boolean
}

/**
 * Load the messages immediately preceding each analysed message.
 *
 * `includeContext`/`contextWindow` existed in `WorkerConfig` with a default of
 * 10 and zero call sites — the feature was declared and never built, so the
 * model judged every message in isolation while the config claimed otherwise.
 * This is that feature.
 *
 * The window is per THREAD, not per channel. `messages.channel_id` holds the
 * parent channel for a thread message, so a channel-wide window would splice
 * an unrelated thread's discussion into the middle of another one — the exact
 * confusion the 2026-10-01 memory rebuild was done to remove. A root-channel
 * message (no `thread_id`) gets its channel-root predecessors instead.
 *
 * One query for the whole batch, not one per message: a 40-message batch would
 * otherwise be 40 round trips inside the moderation call's own lease. It walks
 * each target backwards and stops at `contextWindow` per target, deduplicating
 * as it goes, so the whole window costs one round trip regardless of size.
 *
 * `ORDER BY created_at, id` matches the `(channel_id, created_at, id)` and
 * `(thread_id, created_at, id)` indexes, and `id` breaks ties because Discord
 * snowflakes are monotonic — two messages can share a millisecond.
 *
 * History rows are read from the same table the batch came from, so a message
 * still being processed by another worker can appear. That is harmless: it is
 * text the model would have seen anyway, and it is capped.
 */
async function loadContextHistory(
	pool: Pool,
	batch: readonly ClaimedMessage[],
	window: number,
): Promise<HistoryMessage[]> {
	if (window <= 0 || batch.length === 0) return []
	// Each target carries its own scope, so a batch spanning a thread and a
	// channel root does not collapse into one of them.
	const targets = batch.map((m) => ({
		id: m.id,
		channelId: m.channelId,
		threadId: m.threadId ?? null,
		createdAt: m.createdAt,
	}))
	// `id` leads the ORDER BY because DISTINCT ON requires it — Postgres keeps
	// whichever row it saw first per id, and every target reaches the same message
	// with the same columns, so which one wins is irrelevant. The result is
	// re-sorted chronologically below rather than trusted from SQL, because
	// `id`-order is chronological only by the accident that Discord snowflakes
	// grow with time.
	//
	// One `LATERAL ... LIMIT` per target, not a plain join with a window: the
	// window form had to materialise EVERY message older than the target in the
	// channel before `row_number()` could discard all but `window` of them — a
	// 50-message batch on a busy channel read 1.66M rows to keep 500, spilling
	// 564 MB of temp files per retention window. `LIMIT` inside the lateral lets
	// the backward index scan stop after `window` rows, so the cost is
	// `window` per target instead of the whole channel history.
	//
	// The row comparison `(created_at, id) < (target_created_at, target_id)` is
	// the index-usable spelling of the same predicate the OR form expressed: it
	// matches the `(channel_id, created_at, id)` index as a single range scan,
	// where `created_at < x OR (created_at = x AND id < y)` degrades to a
	// bitmap-or plus a filter.
	const { rows } = await pool.query<HistoryMessage>(
		`WITH targets AS (
       SELECT * FROM unnest(
         $1::text[], $2::text[], $3::text[], $4::bigint[]
       ) AS t(id, "channelId", "threadId", "createdAt")
     )
     SELECT DISTINCT ON (h.id)
            h.id, h.channel_id AS "channelId", h.thread_id AS "threadId",
            h.created_at AS "createdAt", h.user_id AS "authorId",
            h.username, h.content, false AS "inBatch"
       FROM targets t
       CROSS JOIN LATERAL (
         SELECT m.id, m.channel_id, m.thread_id, m.created_at,
                m.user_id, m.username,
                COALESCE(m.edited_content, m.content) AS content
           FROM messages m
          WHERE m.channel_id = t."channelId"
            AND m.thread_id IS NOT DISTINCT FROM t."threadId"
            AND (m.created_at, m.id) < (t."createdAt", t.id)
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT $5
       ) h
      ORDER BY h.id, h.created_at, h.id`,
		[
			targets.map((t) => t.id),
			targets.map((t) => t.channelId),
			targets.map((t) => t.threadId),
			targets.map((t) => t.createdAt),
			window,
		],
	)
	const inBatch = new Set(batch.map((m) => m.id))
	// Re-sorted here, in the type's terms, so the guarantee does not depend on
	// how the query happened to be written. Chronological, and `id` breaks the
	// tie because two messages can share a millisecond.
	return rows
		.map((r) => ({ ...r, inBatch: inBatch.has(r.id) }))
		.sort((a, b) =>
			a.createdAt === b.createdAt
				? a.id.localeCompare(b.id)
				: a.createdAt - b.createdAt,
		)
}

/**
 * `loadContextHistory` that cannot fail the batch.
 *
 * Context is an enhancement. A query timeout, a missing index, a bad window —
 * none of those are a reason to leave `attempts` unspent or to park a message
 * as `failed`, because the moderation call itself has everything it needs.
 * Returns "" and lets the prompt be what it was before this feature existed.
 */
export async function loadContextHistorySafely(
	pool: Pool,
	batch: readonly ClaimedMessage[],
	window: number,
): Promise<string> {
	if (window <= 0 || batch.length === 0) return ""
	try {
		const history = await loadContextHistory(pool, batch, window)
		if (history.length === 0) return ""
		return formatConversationHistory(history)
	} catch (e) {
		workerLog.warn(
			{
				err: e instanceof Error ? e.message : String(e),
				batchSize: batch.length,
				window,
			},
			"conversation history unavailable — analysing without it",
		)
		return ""
	}
}

/**
 * Render recent messages that PRECEDED the batch, as one closed block.
 *
 * Labelled `<conversation_history>` and deliberately a closed region rather
 * than a set of sibling `<message>` elements: a second block that looks
 * judgeable invites the model to return a verdict for a row that was already
 * judged, or to delete it twice. Every row carries `context="history"` so the
 * policy can mark it as background rather than work.
 *
 * Empty string when there is no history, so the prompt is exactly what it was
 * before this feature existed.
 */
function formatConversationHistory(history: readonly HistoryMessage[]): string {
	const seen = new Set<string>()
	const lines: string[] = []
	for (const h of history) {
		if (h.inBatch || seen.has(h.id)) continue
		seen.add(h.id)
		// Only the CONTENT is sanitised; the attributes are ours and a snowflake id
		// carries no injection risk. Usernames are user-controlled and escaped.
		const who = escapeXmlAttr(h.authorId)
		lines.push(
			`<message id="${h.id}" author="${who}" ts="${isoFromEpoch(h.createdAt)}" context="history">` +
				`\n${escapeMessageBody(h.content)}\n</message>`,
		)
	}
	if (lines.length === 0) return ""
	return `<conversation_history>\n${lines.join("\n")}\n</conversation_history>`
}

export type NicknameCacheEntry = {
	fingerprint: string
	verdict: ParsedVerdict
}

export function nicknameCleanVerdict(
	messageId: string,
	analysis: string,
): ParsedVerdict {
	return {
		messageId,
		status: "clean",
		action: "clean",
		flags: [],
		categories: [],
		confidence: 1,
		score: 0,
		analysis,
		evidence: [],
		policyVersion: POLICY_VERSION,
	}
}

export function nicknameFingerprint(value: unknown): string {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}
