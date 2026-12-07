/** message-capture prompt text: escaping, link pairing, channel purpose and
 * author identity — the only module here that shapes what the model reads. */

import type { Message } from "discord.js-selfbot-v13"
import type { EmbedEvidence } from "./metadata.js"
import {
	getAttachmentMetadata,
	getEmbedMetadata,
	getStickerMetadata,
	parseRichMessageMetadata,
} from "./metadata.js"

//
// These live here, not in the moderation worker, because this module is the
// one that turns a captured message into prompt text. The worker re-exports
// them so existing importers keep working.
/**
 * Escape a value for use inside an XML attribute.
 *
 * Author names are user-controlled, so they must be escaped — but not wrapped
 * in CDATA, which is only valid for element bodies and corrupts attributes.
 */
export function escapeXmlAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;")
}

/**
 * Escape a message body for inclusion in the prompt.
 *
 * A CDATA wrapper would be the wrong tool here: message content is
 * attacker-controlled and routinely contains the literal sequence `]]>`, which
 * closes a CDATA section early and lets the rest of the message escape into
 * the prompt as markup. Plain entity-escaping has no such terminator, so the
 * model always sees the text as text.
 */
export function escapeMessageBody(value: string, maxLen = 3000): string {
	const capped =
		value.length > maxLen ? `${value.slice(0, maxLen)}…[truncated]` : value
	return capped
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
}

// ─── Link ↔ embed pairing ─────────────────────────────────────────────────────
/** Every `http(s)` URL in the text, in order, de-duplicated. */
export function extractPostedUrls(
	content: string | null | undefined,
): string[] {
	if (!content) return []
	const found = content.match(/https?:\/\/[^\s<>")\]]+/g) ?? []
	return [...new Set(found.map((u) => u.replace(/[.,;:!?]+$/, "")))]
}

/**
 * Comparable form of a URL: no scheme, no `www.`, no trailing slash.
 *
 * Discord wraps every posted link in `t.co`, so the URL in the body is almost
 * never the URL the embed resolved to — a raw string comparison pairs
 * nothing, which is why this normalisation exists.
 */
function normalizeUrl(url: string): string {
	return url
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.replace(/^www\./, "")
		.replace(/\/+$/, "")
}

export interface LinkEmbedPair {
	/** The URL the author actually wrote, as it appears in the message. */
	postedUrl: string
	/** The destination the link resolved to, when known. */
	resolvedUrl: string | null
	/** The embed Discord produced for it — the actual content. */
	embed: EmbedEvidence | null
}

/**
 * Pair each posted link with the embed that resolved it.
 *
 * The moderator must judge the link and its preview as ONE message, and it
 * cannot do that from the two separately: the body carries a `t.co` wrapper
 * and no information, and everything the user actually saw is in the embed.
 *
 * Pairing is best-effort in three steps, because the embed URL is not always
 * the posted URL:
 *   1. exact match on the URL,
 *   2. match on the normalised form (scheme / `www.` / trailing slash),
 *   3. links and embeds matched positionally, in order — the common case,
 *      because the body holds a `t.co` wrapper that matches nothing.
 */
export function pairLinksWithEmbeds(
	content: string | null | undefined,
	metadata: string | null | undefined,
): LinkEmbedPair[] {
	const posted = extractPostedUrls(content)
	const embeds = parseRichMessageMetadata(metadata)?.embeds ?? []
	// An embed with no matching link in the body is still evidence. A bot that
	// posts rich media (image + reactions + caption) sends a message whose
	// `content` is empty and whose only link lives in `embed.url`, so pairing
	// strictly on posted URLs dropped every such message on the floor — which is
	// what produced "empty message with no content" for a message that plainly
	// had a picture on it.
	if (posted.length === 0) {
		return embeds.map((embed) => ({
			postedUrl: "",
			resolvedUrl: embed.url ?? null,
			embed,
		}))
	}
	const pairs: LinkEmbedPair[] = posted.map((postedUrl) => {
		const normalized = normalizeUrl(postedUrl)
		const match = embeds.find(
			(e) =>
				e.url != null &&
				(e.url === postedUrl || normalizeUrl(e.url) === normalized),
		)
		return { postedUrl, resolvedUrl: null, embed: match ?? null }
	})
	// A URL match still leaves `resolvedUrl` unset: the posted URL is often a
	// t.co wrapper, so the destination is the embed's own `url`.
	for (const pair of pairs) {
		if (pair.embed) pair.resolvedUrl = pair.embed.url ?? null
	}
	const spare = embeds.filter((e) => !pairs.some((p) => p.embed === e))
	let next = 0
	for (const pair of pairs) {
		if (pair.embed) continue
		const leftover = spare[next]
		if (!leftover) break
		pair.embed = leftover
		pair.resolvedUrl = leftover.url ?? null
		next += 1
	}
	return pairs
}

/**
 * True when the message says nothing of its own — the body is only links.
 *
 * The judgement that matters is a bare link post: the body carries no words to
 * weigh, so a verdict on it rests entirely on the linked content. That makes
 * it the shape where a model guessing from the domain does the most damage,
 * and it is why the auto-delete gate treats it specially.
 */
export function isLinkOnlyPost(
	content: string | null | undefined,
	metadata: string | null | undefined,
): boolean {
	const urls = extractPostedUrls(content)
	if (urls.length === 0) return false
	const residue = (content ?? "")
		.replace(/https?:\/\/[^\s<>")\]]+/g, " ")
		.replace(/<a?:\w+:\d+>/g, " ")
		.trim()
	if (residue.length > 0) return false
	// A link post that also carries its own media is not a bare link: there is
	// something else for the model to weigh.
	const media = parseRichMessageMetadata(metadata)
	if ((media?.attachments?.length ?? 0) > 0) return false
	if ((media?.stickers?.length ?? 0) > 0) return false
	return true
}

/** The embed body as prompt elements, escaped. */
function renderEmbedBody(embed: EmbedEvidence): string {
	const rows: string[] = []
	const add = (tag: string, value: string, max: number): void => {
		rows.push(`  <${tag}>${escapeMessageBody(value, max)}</${tag}>`)
	}
	if (embed.provider?.name) add("site", embed.provider.name, 200)
	if (embed.title) add("title", embed.title, 400)
	if (embed.description) add("description", embed.description, 1500)
	for (const field of embed.fields.slice(0, 12)) {
		const name = String(field.name ?? "").slice(0, 120)
		rows.push(
			`  <field name="${escapeXmlAttr(name)}">` +
				`${escapeMessageBody(String(field.value ?? ""), 500)}</field>`,
		)
	}
	if (embed.footer?.text) add("footer", embed.footer.text, 200)
	// The image URL matters: a link whose preview is a picture carries all of
	// its content in the picture, not in the text fields.
	if (embed.image) add("image", embed.image, 600)
	// A gifv preview has NO `image` — Discord puts the still in `thumbnail`
	// and the animation in `video`. Rendering only `image` therefore dropped
	// the picture from every GIF link (Klipy/Tenor/Giphy), leaving the model a
	// bare title and an mp4 URL it cannot watch.
	if (embed.thumbnail) add("thumbnail", embed.thumbnail, 600)
	// The type separates a plain link preview from a GIF/animation, which is
	// the difference between "someone shared a page" and "someone shared a
	// clip" — the policy's animation rules key off it.
	if (embed.type) add("type", embed.type, 40)
	if (embed.video?.url) add("video", embed.video.url, 600)
	if (rows.length === 0) {
		return "  <preview>(embed ada tapi tidak ada field yang bisa dibaca)</preview>"
	}
	return rows.join("\n")
}

/**
 * The unified link block for the prompt.
 *
 * WHY THIS EXISTS
 * The moderation prompt interpolated only `message.content`, and the claim
 * query did not even select `metadata`. Everything the author actually posted
 * — the Facebook/Instagram title, description, image and site name that
 * Discord's link-preview bot resolved — was captured, stored, and then never
 * shown to the model. So it judged a bare `t.co` string and invented a verdict
 * from the domain alone, and an empty-bodied message (content `""` because
 * `getDisplayContent` ran before the embed resolved) came back as "empty
 * message with no content".
 *
 * WHAT IT CHANGES
 * One `<link>` element per posted link, carrying the posted URL, the resolved
 * destination and the embed body together, so the model can only judge the
 * combination. A link with no resolved embed says so explicitly, which is what
 * stops it guessing page content from a domain name.
 */
export function formatLinkEvidenceForPrompt(
	content: string | null | undefined,
	metadata: string | null | undefined,
): string {
	const pairs = pairLinksWithEmbeds(content, metadata)
	if (pairs.length === 0) return ""
	const parts = pairs.map((pair) => {
		const head =
			(pair.postedUrl ? ` posted="${escapeXmlAttr(pair.postedUrl)}"` : "") +
			(pair.resolvedUrl
				? ` resolved="${escapeXmlAttr(pair.resolvedUrl)}"`
				: ' resolved=""')
		const body = pair.embed
			? renderEmbedBody(pair.embed)
			: "  <preview>(tidak ada: Discord tidak membuat pratinjau untuk link ini)</preview>"
		return `<link${head}>\n${body}\n </link>`
	})
	return `\n<link_evidence>\n${parts.join("\n")}\n</link_evidence>`
}

// ─── Channel purpose ──────────────────────────────────────────────────────────
/** Longest channel topic rendered into the prompt. */
const MAX_TOPIC_CHARS = 300

/**
 * The channel's own name, topic and thread name, as `<message>` attributes.
 *
 * WHY THIS EXISTS
 * The model is asked to judge whether a message suits the channel it was
 * posted in, and until now the prompt never said what that channel IS. It saw
 * `<message id=… author=… ts=…>` and nothing else, so "is this on topic here?"
 * was answered by guessing from the channel's name — or, when even the name was
 * absent, from nothing at all.
 *
 * `getMessageLocation` captures `channelName`, `topic` and `threadName` with
 * every single message, so the answer was in `messages.metadata` the whole
 * time, stored and never rendered. The concrete damage: a Discord invite posted
 * in the channel whose topic is "share external communities" came back flagged
 * as spam for "promotion without permission, unrelated to the channel's topic"
 * — a verdict about a channel the model had never been shown, and the message
 * was auto-deleted on it.
 *
 * Attributes rather than a sibling block, deliberately: a `<message>`-shaped
 * element would invite the model to return a verdict for it, and the topic is
 * admin-written free text, so it must not sit where a `message_id` is expected.
 * Reuse `parseRichMessageMetadata` rather than reading `metadata` directly: a
 * row captured before this change carries no `channel` key at all, so the
 * lookup has to degrade to an empty string and leave the prompt exactly as it
 * was.
 */
export function formatChannelContextForPrompt(
	metadata: string | null | undefined,
): string {
	const channel = parseRichMessageMetadata(metadata)?.channel
	if (!channel) return ""
	const attr = (name: string, value: string | null | undefined): string =>
		value?.trim()
			? ` ${name}="${escapeXmlAttr(value.trim().slice(0, MAX_TOPIC_CHARS))}"`
			: ""
	return (
		attr("channel", channel.channelName) +
		attr("topic", channel.topic) +
		attr("thread", channel.threadName)
	)
}

// ─── Author identity ─────────────────────────────────────────────────────────
/**
 * A message author's names, as captured in `messages.metadata`.
 *
 * Every field is optional because the metadata column is nullable and older
 * rows predate some of these keys. `userId` is always known — it is the claim
 * query's own column, not something read out of the blob.
 */
export type PromptAuthor = {
	/** Snowflake. Kept for exact identification when no name was captured. */
	userId: string
	/** Discord's login name, unique account-wide — "budi_dev". */
	username: string | null
	/** The user's chosen display name — "Budi S." */
	globalName: string | null
	/** Per-guild display name, i.e. the nickname when one is set. */
	serverName: string | null
	/** Discord's legacy discriminator, when the account still has one. */
	tag: string | null
}

/**
 * Flatten the captured metadata blob into the author names the prompt uses.
 *
 * `username` is the account-wide name and `member.nickname` the server-scoped
 * one, and both matter: the prompt's `author` attribute has to carry every name
 * a message could be referred to by, or a moderator reading "Zul" cannot tie it
 * to `zulfik_dev`. Kept separate from the formatters below so the mapping is
 * testable on its own. A missing block yields nulls rather than an invented
 * name — an author called "Budi" when the capture held only an id is worse than
 * one that admits it knows the id.
 */
export function extractPromptAuthor(
	authorId: string,
	metadata: string | null | undefined,
): PromptAuthor {
	const empty: PromptAuthor = {
		userId: authorId,
		username: null,
		globalName: null,
		serverName: null,
		tag: null,
	}
	if (!metadata) return empty
	let parsed: unknown
	try {
		parsed = JSON.parse(metadata)
	} catch {
		return empty
	}
	if (typeof parsed !== "object" || parsed === null) return empty
	const root = parsed as {
		author?: Record<string, unknown>
		member?: Record<string, unknown> | null
	}
	const a = root.author ?? {}
	const m = root.member ?? {}
	const str = (v: unknown): string | null =>
		typeof v === "string" && v.trim().length > 0 ? v.trim() : null
	// `member.displayName` IS the nickname on a guild message, so it is the
	// server-scoped name. `author.globalName` is the account-wide display name,
	// which is what this library populates on the author object.
	return {
		userId: authorId,
		username: str(a.username),
		globalName: str(a.globalName),
		serverName: str(m.nickname) ?? str(m.displayName),
		tag: str(a.tag),
	}
}

/**
 * Render an author for the `<message author="…">` attribute.
 *
 * Carries every name the capture knows, deduplicated, because that string is
 * the only thing tying the message in front of the model to a human being. The
 * snowflake always closes it, so an id-only author is still distinguishable and
 * never renders as an empty attribute.
 *
 * Escaped for an XML attribute — display names are user-controlled.
 */
export function formatAuthorForPrompt(author: PromptAuthor): string {
	const parts = [author.username, author.globalName, author.serverName].filter(
		(n): n is string => Boolean(n?.trim()),
	)
	parts.push(author.userId)
	return escapeXmlAttr([...new Set(parts)].join(" | "))
}

/**
 * True when the sender set `SUPPRESS_EMBEDS` on the message.
 *
 * Discord omits the embed array entirely for such a message, so there is
 * nothing to read and nothing that will ever arrive later — a `messageUpdate`
 * does not bring it back. It is NOT a capture failure: the same gateway
 * captures embeds from other bots at 100% (Jockie Music 129/129), so the
 * difference is this flag on the sender's side.
 *
 * The verdict for such a message has to be "cannot judge", not "empty" and
 * never a delete. Judging from nothing is what deleted the Facebook shares.
 */
export function hasSuppressedEmbeds(
	metadata: string | null | undefined,
): boolean {
	const parsed = parseRichMessageMetadata(metadata)
	if (!parsed) return false
	const flags = (
		parsed as {
			flagNames?: unknown
		}
	).flagNames
	if (Array.isArray(flags)) {
		return flags.some(
			(f) => typeof f === "string" && f.toUpperCase() === "SUPPRESS_EMBEDS",
		)
	}
	return false
}

export function getDisplayContent(message: Message): string {
	if (message.content.trim().length > 0) return message.content
	const stickers = getStickerMetadata(message)
	if (stickers.length > 0) {
		return stickers.map((sticker) => `[Sticker: ${sticker.name}]`).join(" ")
	}
	const attachments = getAttachmentMetadata(message)
	if (attachments.length > 0) {
		return attachments
			.map((attachment) => `[Attachment: ${attachment.name}]`)
			.join(" ")
	}
	const embeds = getEmbedMetadata(message)
	if (embeds.length > 0) {
		return embeds
			.map((embed) => embed.title || embed.description || "[Embed]")
			.join(" ")
	}
	return ""
}
