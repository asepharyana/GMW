/** message-capture: feature implementation and public API in one module. */

import type {
	Client,
	Message,
	TextChannel,
	ThreadChannel,
} from "discord.js-selfbot-v13"
import type { SQL } from "drizzle-orm"
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	isNull,
	notInArray,
	or,
	sql,
} from "drizzle-orm"
import type { NodePgDatabase } from "drizzle-orm/node-postgres"
import { config } from "../core/config/index.js"
import type {
	AIStatus,
	AnalysisQueueStatus,
	AnalysisResult,
	AttachmentRecord,
	BroadcasterClient,
	DashboardMessage,
	MessageQuery,
	MessageRecord,
	MessageReview,
	ModerationAction,
	ModerationActionType,
	ModerationBroadcaster,
	PageResult,
	RetentionPolicy,
	ReviewStatus,
	RoleMetadata,
	UserMetadata,
} from "../core/contracts/moderation-types.js"
import { buildCursorCondition } from "../core/database/cursor.js"
import { getDatabase } from "../core/database/drizzle.js"
import type * as schema from "../core/database/schema.js"
import {
	attachmentsTable,
	messageEditsTable,
	messageReviewsTable,
	messagesTable,
	moderationActionsTable,
	retentionPoliciesTable,
} from "../core/database/schema.js"
import type { EventBroadcaster } from "../core/events/eventBroadcaster.js"
import type { Logger } from "../core/logger/index.js"
import { createChildLogger } from "../core/logger/index.js"
import { pageResult } from "../core/utils/pagination.js"
import { traceId } from "./ai-moderation.js"
import { processAttachmentUpload } from "./attachment-upload.js"

// Message metadata

export interface MessageLocation {
	channelId: string
	threadId: string | null
	threadName: string | null
	channelName: string | null
	/** Channel topic (resmi/deskripsi channel) — strong context for judging
	 *  whether a message fits the channel's purpose. Guarded: some channel
	 *  types (threads on older API builds) expose no topic. */
	topic?: string | null
	nsfw?: boolean
	nsfwLevel?: string | null
	ageRestricted?: boolean
	/** Discord channel type ("GUILD_TEXT", "GUILD_PUBLIC_THREAD", …), so the
	 *  dashboard and the prompt can tell an announcement channel from a support
	 *  thread without resolving the id. */
	channelType?: string | null
	/** Slowmode in seconds. 0 or null means none. */
	rateLimitPerUser?: number | null
	/** Thread-only. Who started it and when. `ownerId` is null when the account
	 *  cannot see the owner (e.g. a thread in a channel it lost access to). */
	threadOwnerId?: string | null
	threadCreatedAt?: number | null
	threadArchived?: boolean | null
	threadLocked?: boolean | null
	threadMemberCount?: number | null
	threadMessageCount?: number | null
	/** Forum/media post tags. Empty for an ordinary channel. */
	appliedTags?: string[]
}

export interface StickerEvidence {
	id: string
	name: string
	url: string
	format: string | null
	/** Alt text a human set on the sticker — often the only description there is. */
	description?: string | null
	/** Owning pack, so the dashboard can group stickers and spot a pack that
	 *  someone posted repeatedly. */
	packId?: string | null
	type?: string | null
	tags?: string[] | null
}

export interface CustomEmojiEvidence {
	id: string
	name: string
	animated: boolean
	url: string
	/** Guild that owns the emoji, or null for a global one. Lets a prompt tell
	 *  "an emoji someone uploaded" from Discord's own set. */
	guildId?: string | null
}

export interface MentionedRoleEvidence {
	id: string
	name: string
	/** Higher = more privileged, so a ping at the mod team is distinguishable
	 *  from a ping at a colour role. */
	position?: number | null
	/** True for @everyone and @here, which are materially different from
	 *  mentioning a named role. */
	isEveryone?: boolean
}

export interface MentionedUserEvidence {
	id: string
	username: string
	/** Bot authors are legitimate moderation context: a raid tool posting fifty
	 *  identical messages looks nothing like a user. */
	bot?: boolean
	displayName?: string | null
	globalName?: string | null
}

export interface PollEvidence {
	question: string | null
	allowMultiselect: boolean
	durationHours: number | null
	answers: Array<{
		id: number
		text: string | null
		/** EMOJI | NUMERIC. A poll of numbers with a question like "how much do you
		 *  bet" is a different moderation signal from a yes/no poll. */
		pollMediaType: string | null
		emoji: string | null
	}>
}

export interface EmbedEvidence {
	title: string | null
	description: string | null
	url: string | null
	color: number | null
	image: string | null
	thumbnail: string | null
	author: {
		name: string | null
		url: string | null
		iconURL: string | null
	} | null
	footer: {
		text: string | null
		iconURL: string | null
	} | null
	fields: Array<{
		name: string
		value: string
		inline: boolean
	}>
	/** "rich", "image", "video", "link", "tweet"… The type alone separates a
	 *  plain link preview from a rich embed, which are different content. */
	type?: string | null
	/** Epoch millis of a timestamp footer, or null. */
	timestamp?: number | null
	/** Video URL for a video embed — YouTube/TikTok embeds put the whole
	 *  offending content in the video, not in the title. */
	video?: {
		url: string | null
		width: number | null
		height: number | null
	} | null
	/** Embed provider ("Twitter", "YouTube", …). */
	provider?: {
		name: string | null
		url: string | null
	} | null
}

export interface AttachmentEvidence {
	id: string
	name: string
	url: string
	contentType: string | null
	size: number
	/** Pixel dimensions; present for images and video, null otherwise. Worth
	 *  capturing: a 2000x3000 phone screenshot reads very differently from a
	 *  64x64 sticker when the vision model looks at it. */
	width?: number | null
	height?: number | null
	/** Seconds, for audio and video. */
	duration?: number | null
	/** User-supplied alt text, which frequently says more than the file does
	 *  (or is itself the thing worth moderating). */
	description?: string | null
	/** Discord's spoiler marker. */
	spoiler?: boolean
	/** "REMIX" when the attachment was edited into a new message. */
	flags?: string[]
}

export interface MessageMediaEvidence {
	stickers: StickerEvidence[]
	embeds: EmbedEvidence[]
	attachments: AttachmentEvidence[]
	customEmojis: CustomEmojiEvidence[]
}

export interface MemberRoleEvidence {
	id: string
	name: string
	/** Role hierarchy. This is what makes a moderation verdict actionable: a
	 *  slur from someone with Manage Server is a different decision from the
	 *  same slur from a drive-by account. */
	position: number
	/** Set for @everyone. */
	isEveryone?: boolean
	/** Role colour, as a Discord colour integer. */
	color?: number | null
	hoist?: boolean
	managed?: boolean
	mentionable?: boolean
}

export interface RichMessageMetadata {
	stickers: Array<StickerEvidence>
	embeds: Array<EmbedEvidence>
	attachments: Array<AttachmentEvidence>
	customEmojis: Array<CustomEmojiEvidence>
	mentionedRoles: Array<MentionedRoleEvidence>
	mentionedUsers: Array<MentionedUserEvidence>
	/** Channel pings, which the old metadata dropped entirely. A link posted
	 *  with a channel ping is a broadcast, not a reply. */
	mentionedChannels: Array<{
		id: string
		name: string | null
		type: string | null
	}>
	author: {
		id: string
		username: string
		tag: string | null
		avatarURL: string | null
		bot: boolean
		/** Display name (the new-style name), when it differs from the username. */
		displayName?: string | null
		globalName?: string | null
		/** Discord system/verified flags, as raw bit values. Distinguishes a
		 *  verified staff badge from an account that merely claims to be staff. */
		flags?: number | null
		accountCreatedTimestamp?: number | null
		system?: boolean
	}
	member: {
		displayName: string | null
		roles: MemberRoleEvidence[]
		joinedTimestamp: number | null
		/** The member's per-guild nickname, when set. */
		nickname?: string | null
		/** Guild-relative permissions, as a JSON-safe array of permission names.
		 *  This is the single most useful fact for deciding whether a message is
		 *  worth escalating: a moderator posting a link is not a spam report. */
		permissions?: string[]
		/** Epoch millis the member is timed out until, or null. A message from a
		 *  currently-timed-out member is worth a look. */
		communicationDisabledUntil?: number | null
		premiumSince?: number | null
		pending?: boolean
	} | null
	channel: MessageLocation
	reference: {
		messageId: string | null
		channelId: string | null
		guildId: string | null
		type: string | null
		content: string | null
		repliedUsername: string | null
		repliedUserId: string | null
		/** Attachments on the replied-to message. A reply that forwards a
		 *  screenshot has no text, so without this the moderator sees an empty
		 *  quote. */
		attachments?: AttachmentEvidence[]
		authorId?: string | null
		authorIsBot?: boolean | null
	} | null
	isCrosspost: boolean
	/** True when the message pinged @everyone or @here. */
	mentionsEveryone?: boolean
	/** Raw MessageFlags bitfield, so any flag Discord adds later is preserved
	 *  instead of being dropped at capture time. */
	flags?: number
	/** Decoded, human-readable flag names — what the prompt actually wants. */
	flagNames?: string[]
	/** Webhook id, when the message came through a webhook. A webhook author is
	 *  not the person whose name it borrows. */
	webhookId?: string | null
	applicationId?: string | null
	/** Pinned state. */
	pinned?: boolean
	/** Text-to-speech read out loud in-channel. */
	tts?: boolean
	/** Discord-generated (join/boost/pin) rather than written by a user. */
	system?: boolean
	/** Timestamp of the last edit, or null. */
	editedTimestamp?: number | null
	/** Position in a thread, when Discord reports it. */
	position?: number | null
	/** A thread was started from this message. */
	hasThread?: boolean
	/** Poll attached to the message. */
	poll?: PollEvidence | null
	/** Components (buttons/selects) attached to the message. */
	componentCount?: number
	/** Set when the account reacted to its own message — a spoiler or a bot
	 *  self-reply, both of which change how the message should be read. */
	selfReacted?: boolean
}

/**
 * Read the channel topic, which Discord only exposes on a *parent* text
 * channel — `ThreadChannel` has no `topic` field at all.
 *
 * Reading `channel.topic` off a thread therefore always returned null, so
 * every thread message lost the one piece of context that says what the
 * thread is for. Fall back to the parent.
 */
function resolveTopic(channel: TextChannel | ThreadChannel): string | null {
	if ("topic" in channel && typeof channel.topic === "string") {
		return channel.topic
	}
	const parent = (channel as ThreadChannel).parent
	if (parent && "topic" in parent && typeof parent.topic === "string") {
		return parent.topic
	}
	return null
}

/**
 * Read the NSFW flag, inheriting it from the parent for threads.
 *
 * `ThreadChannel` has no `nsfw` property (Discord has no per-thread toggle;
 * the flag lives on the parent). The old code read `channel.nsfw` only, so a
 * thread inside an age-restricted channel reported `nsfw: undefined` and both
 * the worker (which skips NSFW messages) and the auto-delete enforcer treated
 * it as safe. Age-restricted channel content was being sent to the moderation
 * model and, when flagged, deleted.
 */
function resolveNsfw(
	channel: TextChannel | ThreadChannel,
): boolean | undefined {
	const self = channel as {
		nsfw?: unknown
	}
	if (typeof self.nsfw === "boolean") return self.nsfw
	if (channel.isThread?.()) {
		const parent = (channel as ThreadChannel).parent as {
			nsfw?: unknown
		} | null
		if (parent && typeof parent.nsfw === "boolean") return parent.nsfw
	}
	return undefined
}

export function getMessageLocation(message: Message): MessageLocation {
	const channel = message.channel as TextChannel | ThreadChannel
	const safetyChannel = channel as TextChannel & {
		nsfw?: boolean
		nsfwLevel?: string | null
	}
	const topic = resolveTopic(channel)
	const nsfw = resolveNsfw(channel)
	if (!channel.isThread?.()) {
		return {
			channelId: message.channelId,
			threadId: null,
			threadName: null,
			channelName: "name" in channel ? channel.name : null,
			topic,
			nsfw,
			nsfwLevel:
				typeof safetyChannel.nsfwLevel === "string"
					? safetyChannel.nsfwLevel
					: null,
			ageRestricted: nsfw,
		}
	}
	return {
		channelId: channel.parentId ?? message.channelId,
		threadId: channel.id,
		threadName: channel.name,
		channelName: channel.parent?.name ?? null,
		topic,
		nsfw,
		nsfwLevel:
			typeof safetyChannel.nsfwLevel === "string"
				? safetyChannel.nsfwLevel
				: null,
		ageRestricted: nsfw,
	}
}

export function getStickerMetadata(
	message: Message,
): RichMessageMetadata["stickers"] {
	return Array.from(message.stickers.values()).map((sticker) => ({
		id: sticker.id,
		name: sticker.name,
		url: sticker.url,
		format: sticker.format ?? null,
		// A sticker's name alone is weak evidence; the description a human wrote
		// for it is usually the actual joke, and it was being thrown away.
		description: sticker.description ?? null,
		packId: sticker.packId ?? null,
		type: sticker.type ?? null,
		tags: sticker.tags ?? null,
	}))
}

/**
 * Extract custom emoji references from message content.
 * Builds Discord CDN URLs for each emoji so they can be downloaded
 * and sent to the vision model for analysis.
 */
export function getCustomEmojiMetadata(
	message: Message,
): RichMessageMetadata["customEmojis"] {
	const CUSTOM_EMOJI_PATTERN = /<(a)?:([a-zA-Z0-9_]+):(\d+)>/g
	const emojis: CustomEmojiEvidence[] = []
	const matches = [...message.content.matchAll(CUSTOM_EMOJI_PATTERN)]
	for (const match of matches) {
		const [, animated, name, id] = match
		const ext = animated ? "gif" : "png"
		emojis.push({
			id,
			name,
			animated: animated === "a",
			url: `https://cdn.discordapp.com/emojis/${id}.${ext}?size=128`,
			// The custom-emoji collection is populated from the guild cache, so
			// presence here means "uploaded to this server".
			guildId: message.guildId ?? null,
		})
	}
	return emojis
}

export function getAttachmentMetadata(
	message: Message,
): RichMessageMetadata["attachments"] {
	return Array.from(message.attachments.values()).map((attachment) => ({
		id: attachment.id,
		name: attachment.name || "unknown",
		url: attachment.url,
		contentType: attachment.contentType ?? null,
		size: attachment.size,
		// Everything below is already on the object discord.js parsed; it was
		// simply never read. Dimensions decide whether the vision model can see
		// the image at all, and the description is frequently the only text.
		width: attachment.width ?? null,
		height: attachment.height ?? null,
		duration: attachment.duration ?? null,
		description: attachment.description ?? null,
		spoiler: Boolean(attachment.spoiler),
		flags: attachment.flags
			? (Object.keys(attachment.flags.toJSON?.() ?? {}) as string[])
			: undefined,
	}))
}

export function getEmbedMetadata(
	message: Message,
): RichMessageMetadata["embeds"] {
	return message.embeds.map((embed) => ({
		title: embed.title ?? null,
		description: embed.description ?? null,
		url: embed.url ?? null,
		color: embed.color ?? null,
		image: embed.image?.url ?? null,
		thumbnail: embed.thumbnail?.url ?? null,
		author: embed.author
			? {
					name: embed.author.name ?? null,
					url: embed.author.url ?? null,
					iconURL: embed.author.iconURL ?? null,
				}
			: null,
		footer: embed.footer
			? {
					text: embed.footer.text ?? null,
					iconURL: embed.footer.iconURL ?? null,
				}
			: null,
		fields: embed.fields.map((field) => ({
			name: field.name,
			value: field.value,
			inline: Boolean(field.inline),
		})),
		type: embed.type ?? null,
		timestamp: embed.timestamp ?? null,
		video: embed.video
			? {
					url: embed.video.url ?? null,
					width: embed.video.width ?? null,
					height: embed.video.height ?? null,
				}
			: null,
		provider: embed.provider
			? { name: embed.provider.name ?? null, url: embed.provider.url ?? null }
			: null,
	}))
}

/** Compare semantic preview evidence; color, timestamp and dimensions are cosmetic. */
function embedEvidenceSignature(embeds: readonly EmbedEvidence[]): string {
	return JSON.stringify(
		embeds.map((embed) => ({
			type: embed.type ?? null,
			title: embed.title ?? null,
			description: embed.description ?? null,
			url: embed.url ?? null,
			image: embed.image ?? null,
			thumbnail: embed.thumbnail ?? null,
			provider: embed.provider
				? { name: embed.provider.name ?? null, url: embed.provider.url ?? null }
				: null,
			author: embed.author
				? { name: embed.author.name ?? null, url: embed.author.url ?? null }
				: null,
			footer: embed.footer?.text ?? null,
			fields: (embed.fields ?? []).map((field) => ({
				name: field.name,
				value: field.value,
			})),
			video: embed.video?.url ?? null,
		})),
	)
}

type ReferencedMessageContent = {
	content: string
	username: string
	userId: string
	attachments: AttachmentEvidence[]
	authorIsBot: boolean
}

/** Normalise one raw discord.js attachment into the stored evidence shape. */
function toAttachmentEvidence(raw: unknown): AttachmentEvidence {
	const a = raw as {
		id: string
		name: string | null
		url: string
		contentType: string | null
		size: number
		width?: number | null
		height?: number | null
	}
	return {
		id: a.id,
		name: a.name || "unknown",
		url: a.url,
		contentType: a.contentType ?? null,
		size: a.size,
		width: a.width ?? null,
		height: a.height ?? null,
	}
}

/**
 * A cached reply target and a forward snapshot expose the same fields
 * (`content`, `author`, attachments), so both are reduced to one shape here.
 * The attachments are passed in already iterated because the two sources
 * reach them differently — and differ on whether a missing collection is an
 * error (cache) or just empty (snapshot).
 */
function toReferencedMessage(
	source: {
		content?: string | null
		author?: {
			username?: string
			id?: string
			bot?: boolean
		} | null
	},
	attachments: Iterable<unknown>,
): ReferencedMessageContent {
	return {
		content: source.content ?? "",
		username: source.author?.username ?? "Unknown",
		userId: source.author?.id ?? "",
		attachments: Array.from(attachments).map(toAttachmentEvidence),
		authorIsBot: Boolean(source.author?.bot),
	}
}

/**
 * Try to get referenced message content from the channel cache or message snapshots.
 * For replies, Discord sends `referenced_message` in the API, which
 * discord.js-selfbot-v13 caches in the channel's message manager.
 * For forwards, Discord sends `message_snapshots` which discord.js-selfbot-v13
 * stores in `message.messageSnapshots` as a Collection of partial Message objects.
 * Returns null if the message can't be resolved from either source.
 */
function getReferencedMessageContent(
	message: Message,
): ReferencedMessageContent | null {
	const ref = message.reference
	if (!ref?.messageId) return null
	// 1. Channel cache — works for same-channel replies/forwards
	try {
		const cached = (message.channel as any)?.messages?.cache?.get(ref.messageId)
		if (cached) {
			return toReferencedMessage(
				cached,
				(
					cached.attachments as {
						values: () => Iterable<unknown>
					}
				).values(),
			)
		}
	} catch {
		// Cache may not be available or message not in it
	}
	// 2. messageSnapshots — works for cross-channel/cross-server forwards
	//    Discord API sends message_snapshots for FORWARD type messages,
	//    and discord.js-selfbot-v13 stores them in message.messageSnapshots.
	try {
		const snapshot = message.messageSnapshots?.get(ref.messageId)
		if (snapshot) {
			return toReferencedMessage(
				snapshot as any,
				(
					snapshot as {
						attachments?: {
							values: () => Iterable<unknown>
						}
					}
				).attachments?.values() ?? [],
			)
		}
	} catch {
		// Snapshots may not be available
	}
	return null
}

/**
 * Decode a MessageFlags bitfield into names.
 *
 * The numeric value is stored as well, so a flag Discord adds later is
 * preserved in the metadata even though this list predates it. Without the
 * names the raw bitfield is unreadable in a prompt.
 */
export function decodeMessageFlags(flags: unknown): {
	raw: number
	names: string[]
} {
	const raw = typeof flags === "number" ? flags : 0
	const names: string[] = []
	if (raw === 0) return { raw, names }
	const KNOWN: Array<[number, string]> = [
		[1 << 0, "CROSSPOSTED"],
		[1 << 1, "IS_CROSSPOST"],
		[1 << 2, "SUPPRESS_EMBEDS"],
		[1 << 3, "SOURCE_MESSAGE_DELETED"],
		[1 << 4, "URGENT"],
		[1 << 5, "HAS_THREAD"],
		[1 << 6, "EPHEMERAL"],
		[1 << 7, "LOADING"],
		[1 << 8, "FAILED_TO_MENTION_SOME_ROLES_IN_THREAD"],
		[1 << 9, "SUPPRESS_NOTIFICATIONS"],
		[1 << 12, "IS_VOICE_MESSAGE"],
		[1 << 13, "HAS_SNAPSHOT"],
		[1 << 14, "IS_COMPONENTS_V2"],
		[1 << 15, "IS_FORWARD"],
	]
	for (const [bit, name] of KNOWN) {
		if (raw & bit) names.push(name)
	}
	return { raw, names }
}

/**
 * Read a member's effective permissions as plain names.
 *
 * Guild-wide permissions, not per-channel: it is the cheapest available
 * signal for "is this person a moderator", which decides whether a message is
 * an escalation or a routine one. `toArray()` throws on unknown bits on
 * older discord.js, so it is guarded — a throw here would drop the whole
 * message.
 */
export function getMemberPermissionNames(
	permissions:
		| {
				toArray?: () => string[]
		  }
		| null
		| undefined,
): string[] {
	if (!permissions || typeof permissions.toArray !== "function") return []
	try {
		const list = permissions.toArray()
		return Array.isArray(list) ? list.filter((p) => typeof p === "string") : []
	} catch {
		return []
	}
}

export function getMessageMetadata(message: Message): RichMessageMetadata {
	const member = message.member
	const referenceContent = getReferencedMessageContent(message)
	const ref = message.reference
	const flagInfo = decodeMessageFlags(message.flags?.bitfield ?? 0)
	return {
		stickers: getStickerMetadata(message),
		embeds: getEmbedMetadata(message),
		attachments: getAttachmentMetadata(message),
		customEmojis: getCustomEmojiMetadata(message),
		mentionedRoles: Array.from(message.mentions?.roles?.values() ?? []).map(
			(role) => ({
				id: role.id,
				name: role.name,
				position: role.position ?? null,
				isEveryone: role.id === message.guildId,
			}),
		),
		mentionedUsers: Array.from(message.mentions?.users?.values() ?? []).map(
			(user) => ({
				id: user.id,
				username: user.username,
				bot: Boolean(user.bot),
				displayName:
					(
						user as {
							displayName?: string
						}
					).displayName ?? null,
				globalName:
					(
						user as {
							globalName?: string | null
						}
					).globalName ?? null,
			}),
		),
		mentionedChannels: Array.from(
			message.mentions?.channels?.values() ?? [],
		).map((channel) => ({
			id: channel.id,
			name:
				"name" in channel
					? ((
							channel as {
								name?: string
							}
						).name ?? null)
					: null,
			type:
				(
					channel as {
						type?: string
					}
				).type ?? null,
		})),
		author: {
			id: message.author.id,
			username: message.author.username,
			tag: "tag" in message.author ? message.author.tag : null,
			avatarURL: message.author.avatarURL() ?? null,
			bot: Boolean(message.author.bot),
			displayName: message.author.displayName ?? null,
			globalName: message.author.globalName ?? null,
			// Bitfield, not the resolved object: UserFlags resolves lazily and can
			// be null on a partial user, and the raw value always survives.
			flags: message.author.flags?.bitfield ?? null,
			accountCreatedTimestamp: message.author.createdTimestamp ?? null,
			system: Boolean(
				(
					message.author as {
						system?: boolean
					}
				).system,
			),
		},
		member: member
			? {
					displayName: member.displayName ?? null,
					roles: member.roles.cache.map((role) => ({
						id: role.id,
						name: role.name,
						// Role position is what turns a verdict into a decision: the same
						// word from an admin and from a drive-by are not the same event.
						position: role.position,
						isEveryone: role.id === member.guild?.id,
						color: role.color ?? null,
						hoist: Boolean(role.hoist),
						managed: Boolean(role.managed),
						mentionable: Boolean(role.mentionable),
					})),
					joinedTimestamp: member.joinedTimestamp ?? null,
					nickname: member.nickname ?? null,
					permissions: getMemberPermissionNames(member.permissions),
					communicationDisabledUntil:
						member.communicationDisabledUntilTimestamp ?? null,
					premiumSince: member.premiumSinceTimestamp ?? null,
					pending: Boolean(member.pending),
				}
			: null,
		channel: getMessageLocation(message),
		reference: ref
			? {
					messageId: ref.messageId ?? null,
					channelId: ref.channelId ?? null,
					guildId: ref.guildId ?? null,
					type: (ref.type as unknown as string | undefined) ?? null,
					content: referenceContent?.content ?? null,
					repliedUsername: referenceContent?.username ?? null,
					repliedUserId: referenceContent?.userId || null,
					attachments: referenceContent?.attachments ?? [],
					authorId: referenceContent?.userId || null,
					authorIsBot: referenceContent?.authorIsBot ?? null,
				}
			: null,
		isCrosspost: message.flags?.has(1 << 1) ?? false,
		// @everyone / @here, which the old metadata could not express at all:
		// `mentions.roles` never contains it, so a mass ping looked like a
		// message with no role mentions.
		mentionsEveryone: Boolean(message.mentions?.everyone),
		flags: flagInfo.raw,
		flagNames: flagInfo.names,
		webhookId: message.webhookId ?? null,
		applicationId: message.applicationId ?? null,
		pinned: Boolean(message.pinned),
		tts: Boolean(message.tts),
		system: Boolean(message.system),
		editedTimestamp: message.editedTimestamp ?? null,
		position: message.position ?? null,
		hasThread: Boolean(message.hasThread),
		poll: getPollMetadata(message),
		// `components` is a plain array on a full message but absent on a partial
		// one. Array.isArray() collapsed both cases to 0; read the length
		// defensively so a real component row is never reported as "none".
		componentCount: Array.isArray(message.components)
			? message.components.length
			: ((
					message as {
						components?: {
							length?: number
						}
					}
				).components?.length ?? 0),
	}
}

/**
 * Poll metadata, or null.
 *
 * A poll is often the whole message: "who wants to bet $500" is four words and
 * a poll, and without this the moderator saw an empty body.
 */
function getPollMetadata(message: Message): PollEvidence | null {
	const poll = message.poll
	if (!poll) return null
	try {
		return {
			question: poll.question?.text ?? null,
			allowMultiselect: Boolean(poll.allowMultiselect),
			durationHours: Number.isFinite(poll.expiresTimestamp)
				? Math.max(
						0,
						Math.round((poll.expiresTimestamp - Date.now() / 1000) / 3600),
					)
				: null,
			answers: Array.from(poll.answers.values()).map((answer) => {
				// `answer.emoji` is an Emoji object, not a string. JSON.stringify of
				// that is a whole object graph in the metadata column, so flatten it
				// to the token a human would read.
				const emoji = answer.emoji as {
					name?: string | null
					id?: string | null
					animated?: boolean
				} | null
				return {
					id: answer.id,
					text: answer.text ?? null,
					// PollAnswer exposes the media through the parent poll's question
					// shape; the durable per-answer signal is the text.
					pollMediaType: answer.text != null ? "TEXT" : "EMOJI",
					emoji: emoji
						? emoji.id
							? `<${emoji.animated ? "a" : ""}:${emoji.name ?? "_"}:${emoji.id}>`
							: (emoji.name ?? null)
						: null,
				}
			}),
		}
	} catch {
		// A partially-populated poll must not cost us the whole metadata object.
		return null
	}
}

export function parseRichMessageMetadata(
	metadata: string | null | undefined,
): RichMessageMetadata | null {
	if (!metadata) return null
	try {
		const parsed = JSON.parse(metadata) as Partial<RichMessageMetadata>
		return {
			stickers: Array.isArray(parsed.stickers) ? parsed.stickers : [],
			embeds: Array.isArray(parsed.embeds) ? parsed.embeds : [],
			attachments: Array.isArray(parsed.attachments) ? parsed.attachments : [],
			customEmojis: Array.isArray(parsed.customEmojis)
				? parsed.customEmojis
				: [],
			mentionedRoles: Array.isArray(parsed.mentionedRoles)
				? parsed.mentionedRoles
				: [],
			mentionedUsers: Array.isArray(parsed.mentionedUsers)
				? parsed.mentionedUsers
				: [],
			// Optional keys pass through only when present, so a row captured
			// before these fields existed still parses — and still round-trips
			// without inventing values it never had.
			mentionedChannels: Array.isArray(parsed.mentionedChannels)
				? parsed.mentionedChannels
				: [],
			author: parsed.author as RichMessageMetadata["author"],
			member: (parsed.member ?? null) as RichMessageMetadata["member"],
			channel: parsed.channel as RichMessageMetadata["channel"],
			reference: (parsed.reference ?? null) as RichMessageMetadata["reference"],
			isCrosspost: Boolean(parsed.isCrosspost),
			...(typeof parsed.mentionsEveryone === "boolean"
				? { mentionsEveryone: parsed.mentionsEveryone }
				: {}),
			...(typeof parsed.flags === "number" ? { flags: parsed.flags } : {}),
			...(Array.isArray(parsed.flagNames)
				? { flagNames: parsed.flagNames }
				: {}),
			...(parsed.webhookId !== undefined
				? { webhookId: parsed.webhookId }
				: {}),
			...(parsed.applicationId !== undefined
				? { applicationId: parsed.applicationId }
				: {}),
			...(typeof parsed.pinned === "boolean" ? { pinned: parsed.pinned } : {}),
			...(typeof parsed.tts === "boolean" ? { tts: parsed.tts } : {}),
			...(typeof parsed.system === "boolean" ? { system: parsed.system } : {}),
			...(parsed.editedTimestamp !== undefined
				? { editedTimestamp: parsed.editedTimestamp }
				: {}),
			...(parsed.position !== undefined ? { position: parsed.position } : {}),
			...(typeof parsed.hasThread === "boolean"
				? { hasThread: parsed.hasThread }
				: {}),
			...(parsed.poll !== undefined ? { poll: parsed.poll } : {}),
			...(typeof parsed.componentCount === "number"
				? { componentCount: parsed.componentCount }
				: {}),
		}
	} catch {
		return null
	}
}

/**
 * Attachments recorded on a stored row, for comparing a live message against
 * its persisted copy. Returns [] for a row captured before attachments were
 * recorded, so the caller sees "no attachments" rather than throwing.
 */
export function getAttachmentsFromMetadata(
	metadata: string | null | undefined,
): AttachmentEvidence[] {
	return parseRichMessageMetadata(metadata)?.attachments ?? []
}

export function extractMessageMediaEvidence(
	metadata: string | null | undefined,
): MessageMediaEvidence {
	const parsed = parseRichMessageMetadata(metadata)
	return {
		stickers: parsed?.stickers ?? [],
		embeds: parsed?.embeds ?? [],
		attachments: parsed?.attachments ?? [],
		customEmojis: parsed?.customEmojis ?? [],
	}
}

// ─── Prompt-safe escaping ─────────────────────────────────────────────────────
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

// Event contracts

// Local-only types (not shared across services)
export type ModerationWsEvent =
	| {
			type: "ui_state"
			state: unknown
	  }
	| {
			type: "user_state"
			users: unknown[]
	  }
	| {
			type: "message_created"
			data: MessageRecord
	  }
	| {
			type: "message_updated"
			data: Partial<MessageRecord> & {
				id: string
			}
	  }
	| {
			type: "message_deleted"
			data: {
				id: string
				deleted_at: number
			}
	  }
	| {
			type: "message_analyzed"
			data: MessageRecord
	  }
	| {
			type: "attachment_created"
			data: AttachmentRecord
	  }
	| {
			type: "analysis_queue_status"
			data: AnalysisQueueStatus
	  }

// Persistence error handling

/**
 * Run a repository operation; if it throws, log `message` with `context` and
 * the error text, then rethrow the ORIGINAL error. Callers still see the same
 * exception — this only removes the identical try/catch/log/rethrow wrapper
 * every query method used to carry.
 */
export async function withErrorLog<T>(
	logger: Logger,
	context: Record<string, unknown>,
	message: string,
	operation: () => Promise<T>,
): Promise<T> {
	try {
		return await operation()
	} catch (error) {
		logger.error(
			{
				...context,
				error: error instanceof Error ? error.message : String(error),
			},
			message,
		)
		throw error
	}
}

// Message writes

type MessageInsert = typeof messagesTable.$inferInsert

// ─── Shared Helpers ──────────────────────────────────────────────────────────
export function channelOrThreadCondition(
	channelId: string,
	table?: {
		channel_id: any
		thread_id: any
	},
): SQL {
	const t = table ?? messagesTable
	return or(eq(t.channel_id, channelId), eq(t.thread_id, channelId)) as SQL
}

// ─── MessagesCrud Class ──────────────────────────────────────────────────────
export class MessagesCrud {
	private logger: Logger
	constructor(
		protected db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = _parentLogger ?? createChildLogger("messages-crud")
	}
	// ── INSERT ──────────────────────────────────────────────────────────────────
	async insertMessage(message: MessageRecord): Promise<void> {
		this.logger.debug({ messageId: message.id }, "insertMessage entry")
		await withErrorLog(
			this.logger,
			{ messageId: message.id },
			"Failed to insert message",
			() =>
				this.db
					.insert(messagesTable)
					.values(message as MessageInsert)
					.onConflictDoNothing(),
		)
	}
	async upsertMessageForCapture(
		message: MessageRecord,
		attachments: readonly AttachmentRecord[] = [],
	): Promise<boolean> {
		this.logger.debug(
			{ messageId: message.id },
			"upsertMessageForCapture entry",
		)
		return withErrorLog(
			this.logger,
			{ messageId: message.id },
			"Failed to upsert message for capture",
			async () => {
				const messageWithAIStatus = {
					...message,
					ai_status: "pending" as const,
				}
				const rows = await this.db.transaction(async (tx) => {
					const inserted = await tx
						.insert(messagesTable)
						.values(messageWithAIStatus as MessageInsert)
						.onConflictDoNothing()
						.returning({ id: messagesTable.id })
					if (inserted.length > 0 && attachments.length > 0) {
						await tx
							.insert(attachmentsTable)
							.values([...attachments])
							.onConflictDoNothing()
					}
					return inserted
				})
				// Stage 1 of the trace. `inserted` distinguishes a genuinely new message
				// from a re-delivery (edits, gateway reconnects replaying history), which
				// is the difference between "queued for analysis" and "already known" —
				// worth one line, because a duplicate-delivery storm looks exactly like a
				// capture failure otherwise.
				if (rows.length > 0) {
					this.logger.info(
						{
							trace: traceId(message.id),
							messageId: message.id,
							stage: "captured",
							channelId: message.channel_id,
							authorId: message.user_id,
							contentChars: (message.content ?? "").length,
							inserted: true,
						},
						"message captured; queued for analysis",
					)
				} else {
					this.logger.debug(
						{
							trace: traceId(message.id),
							messageId: message.id,
							stage: "captured",
							inserted: false,
						},
						"message already stored; not re-queued",
					)
				}
				return rows.length > 0
			},
		)
	}
	// ── UPDATE ──────────────────────────────────────────────────────────────────
	/**
	 * `metadata` is the REFRESHED metadata, not the stored one. An edit that
	 * adds an attachment or changes the reply target leaves the text identical,
	 * so without this the row kept describing the pre-edit message and the
	 * re-analysis was asked to judge evidence that was not there.
	 */
	async updateMessageAsEdited(
		messageId: string,
		editedContent: string,
		editedAt: number,
		metadata?: string,
	): Promise<void> {
		this.logger.debug({ messageId }, "updateMessageAsEdited entry")
		await withErrorLog(
			this.logger,
			{ messageId },
			"Failed to update message as edited",
			async () => {
				await this.db.transaction(async (tx) => {
					const [message] = await tx
						.select()
						.from(messagesTable)
						.where(eq(messagesTable.id, messageId))
						.for("update")
					if (!message) return
					// Commit the current attachment set and requeue atomically. Retained
					// attachments keep their upload state and uploaded URL.
					if (metadata !== undefined) {
						const raw = JSON.parse(metadata)
						if (Array.isArray(raw?.attachments)) {
							const attachments = getAttachmentsFromMetadata(metadata)
							const ids = attachments.map((item) => item.id)
							await tx
								.delete(attachmentsTable)
								.where(
									and(
										eq(attachmentsTable.message_id, messageId),
										ids.length
											? notInArray(attachmentsTable.id, ids)
											: undefined,
									),
								)
							for (const item of attachments) {
								const current = {
									filename: item.name,
									size: item.size,
									type: item.contentType ?? "application/octet-stream",
									discord_url: item.url,
								}
								await tx
									.insert(attachmentsTable)
									.values({
										id: item.id,
										message_id: messageId,
										guild_id: message.guild_id,
										channel_id: message.channel_id,
										thread_id: message.thread_id,
										user_id: message.user_id,
										created_at: editedAt,
										...current,
									})
									.onConflictDoUpdate({
										target: attachmentsTable.id,
										set: current,
										setWhere: eq(attachmentsTable.message_id, messageId),
									})
							}
						}
					}
					await tx
						.update(messagesTable)
						.set({
							edited_content: editedContent,
							edited_at: editedAt,
							type: "edited",
							...(metadata !== undefined ? { metadata } : {}),
							ai_status: "pending",
							ai_moderation_flags: null,
							ai_moderation_score: null,
							ai_analysis: null,
							ai_categories: null,
							ai_confidence: null,
							ai_analyzed_at: null,
							ai_error: null,
						})
						.where(eq(messagesTable.id, messageId))
				})
			},
		)
	}
	async updateMessageAsDeleted(
		messageId: string,
		deletedAt: number,
	): Promise<void> {
		this.logger.debug({ messageId }, "updateMessageAsDeleted entry")
		await withErrorLog(
			this.logger,
			{ messageId },
			"Failed to update message as deleted",
			() =>
				this.db
					.update(messagesTable)
					.set({
						deleted_at: deletedAt,
						type: "deleted",
					})
					.where(eq(messagesTable.id, messageId)),
		)
	}
	// ── EDIT HISTORY ──────────────────────────────────────────────────────────────
	async insertMessageEdit(
		messageId: string,
		oldContent: string,
		editedAt: number,
	): Promise<void> {
		this.logger.debug({ messageId }, "insertMessageEdit entry")
		await withErrorLog(
			this.logger,
			{ messageId },
			"Failed to insert message edit",
			() =>
				this.db
					.insert(messageEditsTable)
					.values({
						message_id: messageId,
						old_content: oldContent,
						edited_at: editedAt,
					})
					.onConflictDoNothing(),
		)
	}
	// ── GET ─────────────────────────────────────────────────────────────────────
	async getMessagesByChannel(
		channelId: string,
		limit: number = 50,
		offset: number = 0,
		guildId?: string,
	): Promise<MessageRecord[]> {
		this.logger.debug(
			{ channelId, limit, offset, guildId },
			"getMessagesByChannel entry",
		)
		return withErrorLog(
			this.logger,
			{ channelId },
			"Failed to get messages by channel",
			async () => {
				const conditions: SQL[] = [channelOrThreadCondition(channelId)]
				if (guildId) {
					conditions.push(eq(messagesTable.guild_id, guildId))
				}
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(and(...conditions))
					.orderBy(desc(messagesTable.created_at), desc(messagesTable.id))
					.limit(limit)
					.offset(offset)
				return rows as MessageRecord[]
			},
		)
	}
	async getMessageById(messageId: string): Promise<MessageRecord | null> {
		this.logger.debug({ messageId }, "getMessageById entry")
		return withErrorLog(
			this.logger,
			{ messageId },
			"Failed to get message by id",
			async () => {
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(eq(messagesTable.id, messageId))
				return (rows[0] as MessageRecord) ?? null
			},
		)
	}
}

// Attachment persistence

// ─── AttachmentsDb Class ────────────────────────────────────────────────────
export class AttachmentsDb {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = _parentLogger ?? createChildLogger("attachments-db")
	}
	async insertAttachment(attachment: AttachmentRecord): Promise<void> {
		this.logger.debug({ attachmentId: attachment.id }, "insertAttachment entry")
		return withErrorLog(
			this.logger,
			{ attachmentId: attachment.id },
			"Failed to insert attachment",
			async () => {
				await this.db
					.insert(attachmentsTable)
					.values(attachment)
					.onConflictDoNothing()
			},
		)
	}
	async getAttachmentsByChannel(
		channelId: string,
		limit: number = 50,
		offset: number = 0,
		guildId?: string,
	): Promise<AttachmentRecord[]> {
		this.logger.debug(
			{ channelId, limit, offset },
			"getAttachmentsByChannel entry",
		)
		return withErrorLog(
			this.logger,
			{ channelId },
			"Failed to get attachments by channel",
			async () => {
				const conditions: SQL[] = [
					channelOrThreadCondition(channelId, attachmentsTable),
				]
				if (guildId) {
					conditions.push(eq(attachmentsTable.guild_id, guildId))
				}
				const rows = await this.db
					.select()
					.from(attachmentsTable)
					.where(and(...conditions))
					.orderBy(desc(attachmentsTable.created_at))
					.limit(limit)
					.offset(offset)
				return rows as AttachmentRecord[]
			},
		)
	}
	async updateAttachmentAsUploaded(
		attachmentId: string,
		uploadedUrl: string,
		uploadedAt: number,
	): Promise<void> {
		this.logger.debug({ attachmentId }, "updateAttachmentAsUploaded entry")
		return withErrorLog(
			this.logger,
			{ attachmentId },
			"Failed to update attachment as uploaded",
			async () => {
				await this.db
					.update(attachmentsTable)
					.set({
						uploaded_url: uploadedUrl,
						upload_status: "uploaded",
						uploaded_at: uploadedAt,
					})
					.where(eq(attachmentsTable.id, attachmentId))
			},
		)
	}
	async updateAttachmentDiscordUrl(
		attachmentId: string,
		discordUrl: string,
	): Promise<void> {
		this.logger.debug({ attachmentId }, "updateAttachmentDiscordUrl entry")
		return withErrorLog(
			this.logger,
			{ attachmentId },
			"Failed to update attachment Discord URL",
			async () => {
				await this.db
					.update(attachmentsTable)
					.set({ discord_url: discordUrl })
					.where(eq(attachmentsTable.id, attachmentId))
			},
		)
	}
	async updateAttachmentAsFailedUpload(
		attachmentId: string,
		error: string,
	): Promise<void> {
		this.logger.debug({ attachmentId }, "updateAttachmentAsFailedUpload entry")
		return withErrorLog(
			this.logger,
			{ attachmentId },
			"Failed to update attachment as failed",
			async () => {
				await this.db
					.update(attachmentsTable)
					.set({
						upload_status: "failed",
						upload_error: error,
					})
					.where(eq(attachmentsTable.id, attachmentId))
			},
		)
	}
	async getAttachmentsForMessages(
		messageIds: string[],
	): Promise<AttachmentRecord[]> {
		this.logger.debug(
			{ messageIdsCount: messageIds.length },
			"getAttachmentsForMessages entry",
		)
		return withErrorLog(
			this.logger,
			{ messageIds },
			"Failed to get attachments for messages",
			async () => {
				if (messageIds.length === 0) return []
				const rows = await this.db
					.select()
					.from(attachmentsTable)
					.where(inArray(attachmentsTable.message_id, messageIds))
				return rows as AttachmentRecord[]
			},
		)
	}
}

// Analysis persistence

// ─── Helpers ──────────────────────────────────────────────────────────────────
function stringifyAIList(
	value: string[] | string | null | undefined,
): string | null {
	if (value == null) return null
	return Array.isArray(value) ? JSON.stringify(value) : value
}

// ─── Shared query fragments ──────────────────────────────────────────────────
type ConversationRow = {
	thread_id: string | null
	channel_id: string
}

/** Unpaid work: queued for analysis and not deleted. */
function pendingCondition(): SQL {
	return and(
		eq(messagesTable.ai_status, "pending"),
		isNull(messagesTable.deleted_at),
	) as SQL
}

/**
 * Messages the worker gave up on part-way through a batch.
 *
 * "dead", not "error": the v1 pipeline parked an unjudgeable message at
 * 'error'; the v2 state machine parks it at 'dead' after maxAttempts. The
 * 'error' state no longer exists, so a filter on it could never match a row.
 */
function incompleteAnalysisCondition(): SQL {
	return and(
		eq(messagesTable.ai_status, "dead"),
		sql`${messagesTable.ai_moderation_flags} LIKE ${"%analysis_incomplete%"}`,
		sql`(${messagesTable.ai_moderation_flags} IS NULL OR ${messagesTable.ai_moderation_flags} NOT LIKE ${"%individual_analysis_exhausted%"})`,
		isNull(messagesTable.deleted_at),
	) as SQL
}

/** A conversation is a thread, or the channel when there is no thread. */
function inConversation(conversationKey: string): SQL {
	return or(
		eq(messagesTable.thread_id, conversationKey),
		eq(messagesTable.channel_id, conversationKey),
	) as SQL
}

/** Distinct conversation keys, first-seen order preserved. */
function distinctConversationKeys(rows: ConversationRow[]): string[] {
	const keys = new Set<string>()
	for (const row of rows) {
		const key = row.thread_id || row.channel_id
		if (key) keys.add(key)
	}
	return [...keys]
}

// ─── AIAnalysisUpdate interface ──────────────────────────────────────────────
export interface AIAnalysisUpdate {
	/**
	 * Queue state, matching the 0020 CHECK constraint. The v1 values
	 * ("processing", "clean", "warn", "flagged", "error") are rejected by the
	 * database, so they must not be offered here.
	 */
	status: "pending" | "claimed" | "analyzed" | "retry_wait" | "dead" | "skipped"
	flags?: string | null
	score?: number | null
	analysis?: string | null
	categories?: string[] | string | null
	confidence?: number | null
	analyzedAt?: number | null
	/** Wall-clock time the AI analysis (LLM call) took, in milliseconds. */
	analysisDurationMs?: number | null
	error?: string | null
}

// ─── Shared field mapping helper ─────────────────────────────────────────────
function buildAIAnalysisSet(result: AIAnalysisUpdate, now?: number) {
	return {
		ai_status: result.status,
		ai_moderation_flags: result.flags ?? null,
		ai_moderation_score: result.score ?? null,
		ai_analysis: result.analysis ?? null,
		ai_categories: stringifyAIList(result.categories),
		ai_confidence: result.confidence ?? result.score ?? null,
		ai_analyzed_at: result.analyzedAt ?? now ?? Date.now(),
		ai_analysis_duration_ms: result.analysisDurationMs ?? null,
		ai_error: result.error ?? null,
	}
}

// ─── MessagesAnalysis Class ───────────────────────────────────────────────────
export class MessagesAnalysis {
	private logger: Logger
	constructor(
		protected db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("messages-analysis")
	}
	// ── AI Analysis Updates ─────────────────────────────────────────────────────
	async updateMessageAIAnalysis(
		messageId: string,
		result: AIAnalysisUpdate,
	): Promise<MessageRecord | null> {
		this.logger.debug({ messageId }, "updateMessageAIAnalysis entry")
		return withErrorLog(
			this.logger,
			{ messageId },
			"Failed to update message AI analysis",
			async () => {
				await this.db
					.update(messagesTable)
					.set(buildAIAnalysisSet(result))
					.where(eq(messagesTable.id, messageId))
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(eq(messagesTable.id, messageId))
				return (rows[0] as MessageRecord) ?? null
			},
		)
	}
	async updateMessagesAIAnalysisBulk(
		updates: Array<{
			messageId: string
			result: AIAnalysisUpdate
		}>,
	): Promise<MessageRecord[]> {
		this.logger.debug(
			{ count: updates.length },
			"updateMessagesAIAnalysisBulk entry",
		)
		if (updates.length === 0) return []
		return withErrorLog(
			this.logger,
			{},
			"Failed to bulk update messages AI analysis",
			async () => {
				const now = Date.now()
				await this.db.transaction(async (tx) => {
					for (const { messageId, result } of updates) {
						await tx
							.update(messagesTable)
							.set(buildAIAnalysisSet(result, now))
							.where(eq(messagesTable.id, messageId))
					}
				})
				const ids = updates.map(({ messageId }) => messageId)
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(inArray(messagesTable.id, ids))
				return rows as MessageRecord[]
			},
		)
	}
	async getPendingAIAnalysisMessages(
		limit: number = 25,
	): Promise<MessageRecord[]> {
		this.logger.debug({ limit }, "getPendingAIAnalysisMessages entry")
		return withErrorLog(
			this.logger,
			{},
			"Failed to get pending AI analysis messages",
			async () => {
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(pendingCondition())
					.orderBy(asc(messagesTable.created_at))
					.limit(limit)
				return rows as MessageRecord[]
			},
		)
	}
	// ── Conversation Context ────────────────────────────────────────────────────
	async getConversationContextBefore(input: {
		channelId: string
		threadId: string | null
		beforeCreatedAt: number
		limit: number
	}): Promise<MessageRecord[]> {
		this.logger.debug(
			{ channelId: input.channelId, threadId: input.threadId },
			"getConversationContextBefore entry",
		)
		return withErrorLog(
			this.logger,
			{ channelId: input.channelId, threadId: input.threadId },
			"Failed to get conversation context before",
			async () => {
				const { channelId, threadId, beforeCreatedAt, limit } = input
				const locationCondition = threadId
					? eq(messagesTable.thread_id, threadId)
					: eq(messagesTable.channel_id, channelId)
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(
						and(
							locationCondition,
							sql`${messagesTable.created_at} < ${beforeCreatedAt}`,
							isNull(messagesTable.deleted_at),
						),
					)
					.orderBy(desc(messagesTable.created_at))
					.limit(limit)
				return (rows as MessageRecord[]).reverse()
			},
		)
	}
	/**
	 * Lock up to `limit` messages matching `condition` (oldest first, skipping
	 * rows another worker holds) and flip them to "claimed" in one transaction.
	 *
	 * "claimed", not "processing": the 0020 CHECK constraint rejects
	 * "processing", so that write threw a check_violation and the whole
	 * transaction rolled back. The methods that use this have no callers today,
	 * which is why nobody noticed — the next caller would have got an exception
	 * instead of a row.
	 *
	 * UPDATE..RETURNING has no guaranteed row order (Postgres returns rows in
	 * physical update order). Consumers rely on chronological order: the
	 * moderation worker's batch context treats the array as a created_at ASC
	 * prefix, and the context anchor uses messages[0].created_at. So the result
	 * is re-sorted here.
	 */
	private async claimMessages(
		condition: SQL,
		limit: number,
	): Promise<MessageRecord[]> {
		const rows = await this.db.transaction(async (tx) => {
			const pendingIdsQuery = tx
				.select({ id: messagesTable.id })
				.from(messagesTable)
				.where(condition)
				.orderBy(asc(messagesTable.created_at))
				.limit(limit)
				.for("update", { skipLocked: true })
			const pendingIds = (await pendingIdsQuery) as Array<{
				id: string
			}>
			if (pendingIds.length === 0) return []
			return await tx
				.update(messagesTable)
				.set({
					ai_status: "claimed",
					worker_id: null,
					lease_until: null,
					ai_analyzed_at: null,
				})
				.where(
					inArray(
						messagesTable.id,
						pendingIds.map((r) => r.id),
					),
				)
				.returning()
		})
		rows.sort(
			(a, b) =>
				(a as MessageRecord).created_at - (b as MessageRecord).created_at,
		)
		return rows as MessageRecord[]
	}
	async getPendingMessagesByConversation(
		conversationKey: string,
		limit: number = 200,
	): Promise<MessageRecord[]> {
		this.logger.debug(
			{ conversationKey, limit },
			"getPendingMessagesByConversation entry",
		)
		return withErrorLog(
			this.logger,
			{ conversationKey },
			"Failed to get pending messages by conversation",
			() =>
				this.claimMessages(
					and(inConversation(conversationKey), pendingCondition()) as SQL,
					limit,
				),
		)
	}
	async getPendingConversationKeys(limit: number = 500): Promise<string[]> {
		this.logger.debug({ limit }, "getPendingConversationKeys entry")
		return withErrorLog(
			this.logger,
			{},
			"Failed to get pending conversation keys",
			async () => {
				const rows = (await this.db
					.selectDistinct({
						thread_id: messagesTable.thread_id,
						channel_id: messagesTable.channel_id,
					})
					.from(messagesTable)
					.where(pendingCondition())
					.limit(limit)) as ConversationRow[]
				return distinctConversationKeys(rows)
			},
		)
	}
	async getConversationKeysWithIncompleteAnalysis(
		limit: number = 200,
	): Promise<string[]> {
		this.logger.debug(
			{ limit },
			"getConversationKeysWithIncompleteAnalysis entry",
		)
		return withErrorLog(
			this.logger,
			{},
			"Failed to get conversation keys with incomplete analysis",
			async () => {
				const rows = (await this.db
					.selectDistinct({
						thread_id: messagesTable.thread_id,
						channel_id: messagesTable.channel_id,
					})
					.from(messagesTable)
					.where(incompleteAnalysisCondition())
					.limit(limit)) as ConversationRow[]
				return distinctConversationKeys(rows)
			},
		)
	}
	async getIncompleteMessagesByConversation(
		conversationKey: string,
		limit: number = 500,
	): Promise<MessageRecord[]> {
		this.logger.debug(
			{ conversationKey, limit },
			"getIncompleteMessagesByConversation entry",
		)
		return withErrorLog(
			this.logger,
			{ conversationKey },
			"Failed to get incomplete messages by conversation",
			() =>
				this.claimMessages(
					and(
						inConversation(conversationKey),
						incompleteAnalysisCondition(),
					) as SQL,
					limit,
				),
		)
	}
}

// Message cleanup

// ─── MessagesCleanup Class ────────────────────────────────────────────────────
export class MessagesCleanup {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("messages-cleanup")
	}
	async getExpiredMessages(retentionDays: number): Promise<MessageRecord[]> {
		if (retentionDays <= 0) return []
		this.logger.debug({ retentionDays }, "getExpiredMessages entry")
		return withErrorLog(
			this.logger,
			{ retentionDays },
			"Failed to get expired messages",
			async () => {
				const cutoffTime = Date.now() - retentionDays * 24 * 60 * 60 * 1000
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(
						and(
							sql`${messagesTable.created_at} < ${cutoffTime}`,
							isNull(messagesTable.deleted_at),
						),
					)
					.limit(1000)
				return rows as MessageRecord[]
			},
		)
	}
	/**
	 * Last-resort recoverer for rows left `claimed` by a worker that died.
	 *
	 * This used to filter on `ai_status = 'processing'`, a v1 state that the
	 * 0020 CHECK constraint forbids, so it matched nothing and silently always
	 * returned 0 — the failure mode it was written to prevent, invisible
	 * because the catch swallowed the violation.
	 *
	 * v2 reclaims by LEASE, not by a status timeout: a `claimed` row whose
	 * `lease_until` has passed is free to be taken. The authoritative
	 * implementation is `reclaim_expired_claims()` in SQL, which is what the
	 * worker calls; this mirrors its predicate so the two cannot disagree.
	 */
	async revertStuckProcessingMessages(
		timeoutMs: number = 120000,
	): Promise<number> {
		this.logger.debug({ timeoutMs }, "revertStuckProcessingMessages entry")
		try {
			const cutoffTime = Date.now() - timeoutMs
			const rows = await this.db
				.update(messagesTable)
				.set({ ai_status: "pending", worker_id: null, lease_until: null })
				.where(
					and(
						eq(messagesTable.ai_status, "claimed"),
						sql`${messagesTable.lease_until} IS NOT NULL AND ${messagesTable.lease_until} < ${cutoffTime}`,
					),
				)
				.returning({ id: messagesTable.id })
			if (Array.isArray(rows) && rows.length > 0) {
				this.logger.info(
					{
						count: rows.length,
						messageIds: rows.map((r: { id: string }) => r.id),
					},
					"Reverted stuck processing messages back to pending",
				)
			}
			return Array.isArray(rows) ? rows.length : 0
		} catch (error) {
			this.logger.error(
				{ error: error instanceof Error ? error.message : String(error) },
				"Failed to revert stuck processing messages",
			)
			return 0
		}
	}
}

// Message pagination

/** The only values `messages.ai_status` can hold (see migration 0020). */
const QUEUE_STATES = [
	"pending",
	"claimed",
	"analyzed",
	"retry_wait",
	"skipped",
	"dead",
] as const

// ─── Helpers ──────────────────────────────────────────────────────────────────
export function buildListMessageConditions(query: MessageQuery): SQL[] {
	const conditions: SQL[] = []
	if (query.guildId) {
		conditions.push(eq(messagesTable.guild_id, query.guildId))
	}
	if (query.channelId) {
		conditions.push(channelOrThreadCondition(query.channelId))
	}
	if (query.threadId) {
		conditions.push(eq(messagesTable.thread_id, query.threadId))
	}
	if (query.userId) {
		conditions.push(eq(messagesTable.user_id, query.userId))
	}
	// `ai_status` is the QUEUE state in the v2 state machine, not the
	// judgement. It only ever holds:
	//   pending | claimed | analyzed | retry_wait | dead | skipped
	// and a hard CHECK constraint (0020:58) rejects anything else. The v1
	// values this filter used to accept ("clean", "warn", "flagged", "error",
	// "processing") can therefore never match a row, which is why
	// `listReviewMessages` returned an empty page forever: it asked for
	// warnings and flags in a column that no longer holds them.
	//
	// The judgement lives in `verdicts.status`, joined by the backend. This
	// filter is only meaningful for queue state, so it accepts the v2 set.
	if (query.status && query.status.length > 0) {
		const requested = query.status.filter((s) =>
			(QUEUE_STATES as readonly string[]).includes(s),
		)
		if (requested.length > 0) {
			conditions.push(
				inArray(
					messagesTable.ai_status,
					requested as Array<
						| "pending"
						| "claimed"
						| "analyzed"
						| "retry_wait"
						| "dead"
						| "skipped"
					>,
				),
			)
		}
	}
	if (query.q) {
		const pattern = `%${query.q.toLowerCase()}%`
		conditions.push(sql`lower(${messagesTable.content}) like ${pattern}`)
	}
	const cursorCondition = buildCursorCondition(
		messagesTable.created_at,
		messagesTable.id,
		query.cursor,
	)
	if (cursorCondition) {
		conditions.push(cursorCondition)
	}
	return conditions
}

// ─── MessagesPagination Class ────────────────────────────────────────────────
export class MessagesPagination {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("messages-pagination")
	}
	async listMessages(query: MessageQuery): Promise<PageResult<MessageRecord>> {
		this.logger.debug({ query }, "listMessages entry")
		return withErrorLog(
			this.logger,
			{ query },
			"Failed to list messages",
			async () => {
				const conditions = buildListMessageConditions(query)
				// Clamp. `limit` reaches this from the dashboard, and the other two
				// paginated readers (reviews, moderation actions) already clamp:
				//   limit = 0  → .limit(1), hasMore true, data [], lastItem undefined
				//                 → nextCursor null: an empty page the client cannot
				//                   advance past. A silent dead end, no error.
				//   limit < 0  → a Drizzle error.
				const limit = Math.max(1, Math.min(query.limit || 50, 200))
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(conditions.length > 0 ? and(...conditions) : undefined)
					.orderBy(desc(messagesTable.created_at), desc(messagesTable.id))
					.limit(limit + 1)
				return pageResult<MessageRecord>(rows, limit)
			},
		)
	}
	/**
	 * Messages awaiting a human decision.
	 *
	 * The judgement is in `verdicts.status`, not `messages.ai_status`, so this
	 * cannot be expressed as an `ai_status` filter any more. It selects the
	 * terminal queue states (the only ones a reviewer can act on) and leaves
	 * the verdict join to the caller, which already does it.
	 */
	async listReviewMessages(
		query: Omit<MessageQuery, "status">,
	): Promise<PageResult<MessageRecord>> {
		return this.listMessages({
			...query,
			status: ["analyzed"],
		})
	}
}

// Message search

// ─── MessagesSearch Class ─────────────────────────────────────────────────────
export class MessagesSearch {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("messages-search")
	}
	async searchMessages(input: {
		query: string
		channelId?: string
		guildId?: string
		limit?: number
	}): Promise<MessageRecord[]> {
		this.logger.debug({ query: input.query }, "searchMessages entry")
		return withErrorLog(
			this.logger,
			{
				query: input.query,
				channelId: input.channelId,
				guildId: input.guildId,
			},
			"Failed to search messages",
			async () => {
				const { query, channelId, guildId } = input
				// Clamp. An unbounded limit is a full table scan pulled into memory,
				// and this is reachable from the dashboard's search box.
				const limit = Math.min(Math.max(1, input.limit ?? 20), 200)
				// The pattern is LOWERED, because the column is compared with
				// `lower(content)`. The previous code lowercased neither side, so a
				// search for "Halo" found nothing in a column holding "halo".
				//
				// LIKE metacharacters must also be escaped: a user typing `%` or `_`
				// otherwise injects a wildcard and matches every row — the exact
				// opposite of what they asked for, and a cheap way to enumerate the
				// archive.
				const escaped = query.replace(/[\\%_]/g, (c) => `\\${c}`)
				const searchPattern = `%${escaped.toLowerCase()}%`
				const conditions: (SQL | undefined)[] = [
					isNull(messagesTable.deleted_at),
				]
				if (guildId) {
					conditions.push(eq(messagesTable.guild_id, guildId))
				}
				if (channelId) {
					conditions.push(channelOrThreadCondition(channelId))
				}
				conditions.push(
					or(
						sql`lower(${messagesTable.content}) LIKE ${searchPattern} ESCAPE '\\'`,
						sql`lower(${messagesTable.edited_content}) LIKE ${searchPattern} ESCAPE '\\'`,
					),
				)
				const validConditions = conditions.filter(
					(c): c is SQL => c !== undefined,
				)
				const rows = await this.db
					.select()
					.from(messagesTable)
					.where(and(...validConditions))
					.orderBy(desc(messagesTable.created_at))
					.limit(limit)
				return rows as MessageRecord[]
			},
		)
	}
}

// Message persistence facade

// ─── MessagesDb Facade ────────────────────────────────────────────────────────
// Thin facade that delegates to domain-specific sub-modules.
export class MessagesDb {
	private crud: MessagesCrud
	private analysis: MessagesAnalysis
	private search: MessagesSearch
	private pagination: MessagesPagination
	private cleanup: MessagesCleanup
	constructor(db: NodePgDatabase<typeof schema>, _parentLogger?: Logger) {
		const logger = _parentLogger ?? createChildLogger("messages-db")
		this.crud = new MessagesCrud(db, logger)
		this.analysis = new MessagesAnalysis(db, logger)
		this.search = new MessagesSearch(db, logger)
		this.pagination = new MessagesPagination(db, logger)
		this.cleanup = new MessagesCleanup(db, logger)
	}
	// ── CRUD ────────────────────────────────────────────────────────────────
	insertMessage(message: MessageRecord): Promise<void> {
		return this.crud.insertMessage(message)
	}
	upsertMessageForCapture(
		message: MessageRecord,
		attachments: readonly AttachmentRecord[] = [],
	): Promise<boolean> {
		return this.crud.upsertMessageForCapture(message, attachments)
	}
	updateMessageAsEdited(
		messageId: string,
		editedContent: string,
		editedAt: number,
		metadata?: string,
	): Promise<void> {
		return this.crud.updateMessageAsEdited(
			messageId,
			editedContent,
			editedAt,
			metadata,
		)
	}
	updateMessageAsDeleted(messageId: string, deletedAt: number): Promise<void> {
		return this.crud.updateMessageAsDeleted(messageId, deletedAt)
	}
	getMessagesByChannel(
		channelId: string,
		limit?: number,
		offset?: number,
		guildId?: string,
	): Promise<MessageRecord[]> {
		return this.crud.getMessagesByChannel(channelId, limit, offset, guildId)
	}
	getMessageById(messageId: string): Promise<MessageRecord | null> {
		return this.crud.getMessageById(messageId)
	}
	// ── AI Analysis ─────────────────────────────────────────────────────────
	updateMessageAIAnalysis(
		messageId: string,
		result: AIAnalysisUpdate,
	): Promise<MessageRecord | null> {
		return this.analysis.updateMessageAIAnalysis(messageId, result)
	}
	updateMessagesAIAnalysisBulk(
		updates: Array<{
			messageId: string
			result: AIAnalysisUpdate
		}>,
	): Promise<MessageRecord[]> {
		return this.analysis.updateMessagesAIAnalysisBulk(updates)
	}
	getPendingAIAnalysisMessages(limit?: number): Promise<MessageRecord[]> {
		return this.analysis.getPendingAIAnalysisMessages(limit)
	}
	getConversationContextBefore(input: {
		channelId: string
		threadId: string | null
		beforeCreatedAt: number
		limit: number
	}): Promise<MessageRecord[]> {
		return this.analysis.getConversationContextBefore(input)
	}
	getPendingMessagesByConversation(
		conversationKey: string,
		limit?: number,
	): Promise<MessageRecord[]> {
		return this.analysis.getPendingMessagesByConversation(
			conversationKey,
			limit,
		)
	}
	getPendingConversationKeys(limit?: number): Promise<string[]> {
		return this.analysis.getPendingConversationKeys(limit)
	}
	getConversationKeysWithIncompleteAnalysis(limit?: number): Promise<string[]> {
		return this.analysis.getConversationKeysWithIncompleteAnalysis(limit)
	}
	getIncompleteMessagesByConversation(
		conversationKey: string,
		limit?: number,
	): Promise<MessageRecord[]> {
		return this.analysis.getIncompleteMessagesByConversation(
			conversationKey,
			limit,
		)
	}
	// ── Edit History ─────────────────────────────────────────────────────────
	insertMessageEdit(
		messageId: string,
		oldContent: string,
		editedAt: number,
	): Promise<void> {
		return this.crud.insertMessageEdit(messageId, oldContent, editedAt)
	}
	// ── Search ──────────────────────────────────────────────────────────────
	searchMessages(input: {
		query: string
		channelId?: string
		guildId?: string
		limit?: number
	}): Promise<MessageRecord[]> {
		return this.search.searchMessages(input)
	}
	// ── Pagination ──────────────────────────────────────────────────────────
	listMessages(query: MessageQuery): Promise<PageResult<MessageRecord>> {
		return this.pagination.listMessages(query)
	}
	listReviewMessages(
		query: Omit<MessageQuery, "status">,
	): Promise<PageResult<MessageRecord>> {
		return this.pagination.listReviewMessages(query)
	}
	// ── Cleanup ─────────────────────────────────────────────────────────────
	getExpiredMessages(retentionDays: number): Promise<MessageRecord[]> {
		return this.cleanup.getExpiredMessages(retentionDays)
	}
	revertStuckProcessingMessages(timeoutMs?: number): Promise<number> {
		return this.cleanup.revertStuckProcessingMessages(timeoutMs)
	}
}

// Moderation action persistence

let moderationActionsDb_eventBroadcaster: EventBroadcaster | null = null

/** Inject the gateway's event broadcaster so actions can be published live. */
export function setModerationEventBroadcaster(eb: EventBroadcaster): void {
	moderationActionsDb_eventBroadcaster = eb
}

// ─── ModerationActionsDb Class ──────────────────────────────────────────────
export class ModerationActionsDb {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("moderation-actions-db")
	}
	async createModerationAction(
		action: Omit<ModerationAction, "id" | "created_at">,
	): Promise<ModerationAction> {
		this.logger.debug(
			{ guildId: action.guild_id },
			"createModerationAction entry",
		)
		return withErrorLog(
			this.logger,
			{ guildId: action.guild_id },
			"Failed to create moderation action",
			async () => {
				const id = `action-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
				const created_at = Date.now()
				const rows = await this.db
					.insert(moderationActionsTable)
					.values({
						...action,
						id,
						created_at,
					})
					.returning()
				const created = rows[0] as ModerationAction
				// Fire-and-forget live broadcast (backend WS → frontend feed).
				// `moderation_action` is one of the six events the SPA renders, so
				// this row must reach it; a publish failure is logged by the
				// broadcaster and never fails the write.
				if (moderationActionsDb_eventBroadcaster) {
					moderationActionsDb_eventBroadcaster
						.moderationAction(created)
						.catch(() => {})
				}
				return created
			},
		)
	}
	async getModerationAction(id: string): Promise<ModerationAction | null> {
		this.logger.debug({ actionId: id }, "getModerationAction entry")
		return withErrorLog(
			this.logger,
			{ actionId: id },
			"Failed to get moderation action",
			async () => {
				const rows = await this.db
					.select()
					.from(moderationActionsTable)
					.where(eq(moderationActionsTable.id, id))
				return (rows[0] as ModerationAction) || null
			},
		)
	}
	async listModerationActions(query: {
		guildId?: string
		status?: string[]
		cursor?: string
		limit: number
	}): Promise<PageResult<ModerationAction>> {
		this.logger.debug({ query }, "listModerationActions entry")
		return withErrorLog(
			this.logger,
			{},
			"Failed to list moderation actions",
			async () => {
				const limit = Math.max(1, Math.min(query.limit || 50, 100))
				const conditions: SQL[] = []
				if (query.guildId) {
					conditions.push(eq(moderationActionsTable.guild_id, query.guildId))
				}
				if (query.status && query.status.length > 0) {
					conditions.push(
						inArray(
							moderationActionsTable.status,
							query.status as Array<"pending" | "failed" | "executed">,
						),
					)
				}
				const cursorCondition = buildCursorCondition(
					moderationActionsTable.created_at,
					moderationActionsTable.id,
					query.cursor,
				)
				if (cursorCondition) {
					conditions.push(cursorCondition)
				}
				const rows = await this.db
					.select()
					.from(moderationActionsTable)
					.where(conditions.length > 0 ? and(...conditions) : undefined)
					.orderBy(
						desc(moderationActionsTable.created_at),
						desc(moderationActionsTable.id),
					)
					.limit(limit + 1)
				return pageResult<ModerationAction>(rows, limit)
			},
		)
	}
	async updateModerationAction(
		id: string,
		updates: Partial<Omit<ModerationAction, "id" | "created_at">>,
	): Promise<ModerationAction | null> {
		this.logger.debug({ actionId: id }, "updateModerationAction entry")
		return withErrorLog(
			this.logger,
			{ actionId: id },
			"Failed to update moderation action",
			async () => {
				const rows = (await this.db
					.update(moderationActionsTable)
					.set(updates)
					.where(eq(moderationActionsTable.id, id))
					.returning()) as ModerationAction[]
				return rows[0] || null
			},
		)
	}
}

// Retention persistence

// ─── RetentionDb Class ──────────────────────────────────────────────────────
export class RetentionDb {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("retention-db")
	}
	/**
	 * Look up the most specific retention policy for a guild + optional channel.
	 *
	 * Resolution order (most-specific-first):
	 *   1. Channel-level: guild_id + channel_id match
	 *   2. Guild default: guild_id match with channel_id IS NULL
	 *   3. No policy found → null
	 */
	async getRetentionPolicy(
		guildId: string,
		channelId?: string,
	): Promise<RetentionPolicy | null> {
		this.logger.debug({ guildId, channelId }, "getRetentionPolicy entry")
		return withErrorLog(
			this.logger,
			{ guildId, channelId },
			"Failed to get retention policy",
			async () => {
				const conditions = [eq(retentionPoliciesTable.guild_id, guildId)]
				// If a channel is specified, look for a channel-specific policy first
				if (channelId) {
					const channelRows = await this.db
						.select()
						.from(retentionPoliciesTable)
						.where(
							and(
								...conditions,
								eq(retentionPoliciesTable.channel_id, channelId),
							),
						)
					if (channelRows.length > 0) return channelRows[0] as RetentionPolicy
				}
				// Fall back to the guild default (channel_id IS NULL)
				const guildRows = await this.db
					.select()
					.from(retentionPoliciesTable)
					.where(and(...conditions, isNull(retentionPoliciesTable.channel_id)))
				return (guildRows[0] as RetentionPolicy) || null
			},
		)
	}
	async upsertRetentionPolicy(
		policy: Omit<RetentionPolicy, "created_at" | "updated_at">,
	): Promise<RetentionPolicy> {
		this.logger.debug(
			{ guildId: policy.guild_id, channelId: policy.channel_id },
			"upsertRetentionPolicy entry",
		)
		return withErrorLog(
			this.logger,
			{ guildId: policy.guild_id },
			"Failed to upsert retention policy",
			async () => {
				const now = Date.now()
				// Find existing policy that matches guild + optional channel
				const conditions = [
					eq(retentionPoliciesTable.guild_id, policy.guild_id),
				]
				if (policy.channel_id) {
					conditions.push(
						eq(retentionPoliciesTable.channel_id, policy.channel_id),
					)
				} else {
					conditions.push(isNull(retentionPoliciesTable.channel_id))
				}
				const existing = await this.db
					.select({ id: retentionPoliciesTable.id })
					.from(retentionPoliciesTable)
					.where(and(...conditions))
					.limit(1)
				const existingRow = existing[0]
				if (existingRow) {
					const rows = (await this.db
						.update(retentionPoliciesTable)
						.set({
							...policy,
							updated_at: now,
						})
						.where(eq(retentionPoliciesTable.id, existingRow.id))
						.returning()) as RetentionPolicy[]
					return rows[0] as RetentionPolicy
				}
				const id = `policy-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
				const rows = (await this.db
					.insert(retentionPoliciesTable)
					.values({
						...policy,
						id,
						created_at: now,
						updated_at: now,
					})
					.returning()) as RetentionPolicy[]
				return rows[0] as RetentionPolicy
			},
		)
	}
}

// Review persistence

// ─── ReviewsDb Class ────────────────────────────────────────────────────────
export class ReviewsDb {
	private logger: Logger
	constructor(
		private db: NodePgDatabase<typeof schema>,
		_parentLogger?: Logger,
	) {
		this.logger = createChildLogger("reviews-db")
	}
	async createMessageReview(
		review: Omit<MessageReview, "id" | "created_at">,
	): Promise<MessageReview> {
		this.logger.debug(
			{ messageId: review.message_id },
			"createMessageReview entry",
		)
		return withErrorLog(
			this.logger,
			{ messageId: review.message_id },
			"Failed to create message review",
			async () => {
				const id = `review-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
				const created_at = Date.now()
				const rows = await this.db
					.insert(messageReviewsTable)
					.values({
						...review,
						id,
						created_at,
					})
					.returning()
				return rows[0] as MessageReview
			},
		)
	}
	async getMessageReview(id: string): Promise<MessageReview | null> {
		this.logger.debug({ reviewId: id }, "getMessageReview entry")
		return withErrorLog(
			this.logger,
			{ reviewId: id },
			"Failed to get message review",
			async () => {
				const rows = await this.db
					.select()
					.from(messageReviewsTable)
					.where(eq(messageReviewsTable.id, id))
				return (rows[0] as MessageReview) || null
			},
		)
	}
	async listMessageReviews(query: {
		guildId?: string
		channelId?: string
		status?: string[]
		cursor?: string
		limit: number
	}): Promise<PageResult<MessageReview>> {
		this.logger.debug({ query }, "listMessageReviews entry")
		return withErrorLog(
			this.logger,
			{},
			"Failed to list message reviews",
			async () => {
				const limit = Math.max(1, Math.min(query.limit || 50, 100))
				const conditions: SQL[] = []
				if (query.guildId) {
					conditions.push(eq(messageReviewsTable.guild_id, query.guildId))
				}
				if (query.channelId) {
					conditions.push(eq(messageReviewsTable.channel_id, query.channelId))
				}
				if (query.status && query.status.length > 0) {
					conditions.push(
						inArray(
							messageReviewsTable.status,
							query.status as Array<
								"pending" | "approved" | "rejected" | "escalated"
							>,
						),
					)
				}
				const cursorCondition = buildCursorCondition(
					messageReviewsTable.created_at,
					messageReviewsTable.id,
					query.cursor,
				)
				if (cursorCondition) {
					conditions.push(cursorCondition)
				}
				const rows = await this.db
					.select()
					.from(messageReviewsTable)
					.where(conditions.length > 0 ? and(...conditions) : undefined)
					.orderBy(
						desc(messageReviewsTable.created_at),
						desc(messageReviewsTable.id),
					)
					.limit(limit + 1)
				return pageResult<MessageReview>(rows, limit)
			},
		)
	}
	async updateMessageReview(
		id: string,
		updates: Partial<Omit<MessageReview, "id" | "created_at">>,
	): Promise<MessageReview | null> {
		this.logger.debug({ reviewId: id }, "updateMessageReview entry")
		return withErrorLog(
			this.logger,
			{ reviewId: id },
			"Failed to update message review",
			async () => {
				const rows = (await this.db
					.update(messageReviewsTable)
					.set(updates)
					.where(eq(messageReviewsTable.id, id))
					.returning()) as MessageReview[]
				return rows[0] || null
			},
		)
	}
}

// Message store

// ─── MessageStore Facade ────────────────────────────────────────────────────
export class MessageStore {
	readonly messages: MessagesDb
	readonly attachments: AttachmentsDb
	readonly reviews: ReviewsDb
	readonly moderationActions: ModerationActionsDb
	readonly retention: RetentionDb
	constructor(db: NodePgDatabase<typeof schema>, logger: Logger) {
		this.messages = new MessagesDb(db, logger)
		this.attachments = new AttachmentsDb(db, logger)
		this.reviews = new ReviewsDb(db, logger)
		this.moderationActions = new ModerationActionsDb(db, logger)
		this.retention = new RetentionDb(db, logger)
	}
	// ── Edit History ────────────────────────────────────────────────────────
	insertMessageEdit(
		messageId: string,
		oldContent: string,
		editedAt: number,
	): Promise<void> {
		return this.messages.insertMessageEdit(messageId, oldContent, editedAt)
	}
	// ── Messages ───────────────────────────────────────────────────────────
	insertMessage(message: MessageRecord): Promise<void> {
		return this.messages.insertMessage(message)
	}
	upsertMessageForCapture(
		message: MessageRecord,
		attachments: readonly AttachmentRecord[] = [],
	): Promise<boolean> {
		return this.messages.upsertMessageForCapture(message, attachments)
	}
	updateMessageAsEdited(
		messageId: string,
		editedContent: string,
		editedAt: number,
		metadata?: string,
	): Promise<void> {
		return this.messages.updateMessageAsEdited(
			messageId,
			editedContent,
			editedAt,
			metadata,
		)
	}
	updateMessageAsDeleted(messageId: string, deletedAt: number): Promise<void> {
		return this.messages.updateMessageAsDeleted(messageId, deletedAt)
	}
	getMessagesByChannel(
		channelId: string,
		limit?: number,
		offset?: number,
		guildId?: string,
	): Promise<MessageRecord[]> {
		return this.messages.getMessagesByChannel(channelId, limit, offset, guildId)
	}
	updateMessageAIAnalysis(
		messageId: string,
		result: AIAnalysisUpdate,
	): Promise<MessageRecord | null> {
		return this.messages.updateMessageAIAnalysis(messageId, result)
	}
	updateMessagesAIAnalysisBulk(
		updates: Array<{
			messageId: string
			result: AIAnalysisUpdate
		}>,
	): Promise<MessageRecord[]> {
		return this.messages.updateMessagesAIAnalysisBulk(updates)
	}
	getPendingAIAnalysisMessages(limit?: number): Promise<MessageRecord[]> {
		return this.messages.getPendingAIAnalysisMessages(limit)
	}
	getMessageById(messageId: string): Promise<MessageRecord | null> {
		return this.messages.getMessageById(messageId)
	}
	listMessages(query: MessageQuery): Promise<PageResult<MessageRecord>> {
		return this.messages.listMessages(query)
	}
	listReviewMessages(
		query: Omit<MessageQuery, "status">,
	): Promise<PageResult<MessageRecord>> {
		return this.messages.listReviewMessages(query)
	}
	getConversationContextBefore(input: {
		channelId: string
		threadId: string | null
		beforeCreatedAt: number
		limit: number
	}): Promise<MessageRecord[]> {
		return this.messages.getConversationContextBefore(input)
	}
	getPendingMessagesByConversation(
		conversationKey: string,
		limit?: number,
	): Promise<MessageRecord[]> {
		return this.messages.getPendingMessagesByConversation(
			conversationKey,
			limit,
		)
	}
	getPendingConversationKeys(limit?: number): Promise<string[]> {
		return this.messages.getPendingConversationKeys(limit)
	}
	getConversationKeysWithIncompleteAnalysis(limit?: number): Promise<string[]> {
		return this.messages.getConversationKeysWithIncompleteAnalysis(limit)
	}
	getIncompleteMessagesByConversation(
		conversationKey: string,
		limit?: number,
	): Promise<MessageRecord[]> {
		return this.messages.getIncompleteMessagesByConversation(
			conversationKey,
			limit,
		)
	}
	searchMessages(input: {
		query: string
		channelId?: string
		guildId?: string
		limit?: number
	}): Promise<MessageRecord[]> {
		return this.messages.searchMessages(input)
	}
	getExpiredMessages(retentionDays: number): Promise<MessageRecord[]> {
		return this.messages.getExpiredMessages(retentionDays)
	}
	revertStuckProcessingMessages(timeoutMs?: number): Promise<number> {
		return this.messages.revertStuckProcessingMessages(timeoutMs)
	}
	// ── Attachments ────────────────────────────────────────────────────────
	insertAttachment(attachment: AttachmentRecord): Promise<void> {
		return this.attachments.insertAttachment(attachment)
	}
	getAttachmentsByChannel(
		channelId: string,
		limit?: number,
		offset?: number,
		guildId?: string,
	): Promise<AttachmentRecord[]> {
		return this.attachments.getAttachmentsByChannel(
			channelId,
			limit,
			offset,
			guildId,
		)
	}
	updateAttachmentAsUploaded(
		attachmentId: string,
		uploadedUrl: string,
		uploadedAt: number,
	): Promise<void> {
		return this.attachments.updateAttachmentAsUploaded(
			attachmentId,
			uploadedUrl,
			uploadedAt,
		)
	}
	updateAttachmentDiscordUrl(
		attachmentId: string,
		discordUrl: string,
	): Promise<void> {
		return this.attachments.updateAttachmentDiscordUrl(attachmentId, discordUrl)
	}
	updateAttachmentAsFailedUpload(
		attachmentId: string,
		error: string,
	): Promise<void> {
		return this.attachments.updateAttachmentAsFailedUpload(attachmentId, error)
	}
	getAttachmentsForMessages(messageIds: string[]): Promise<AttachmentRecord[]> {
		return this.attachments.getAttachmentsForMessages(messageIds)
	}
	// ── Reviews ────────────────────────────────────────────────────────────
	createMessageReview(
		review: Omit<MessageReview, "id" | "created_at">,
	): Promise<MessageReview> {
		return this.reviews.createMessageReview(review)
	}
	getMessageReview(id: string): Promise<MessageReview | null> {
		return this.reviews.getMessageReview(id)
	}
	listMessageReviews(query: {
		guildId?: string
		channelId?: string
		status?: string[]
		cursor?: string
		limit: number
	}): Promise<PageResult<MessageReview>> {
		return this.reviews.listMessageReviews(query)
	}
	updateMessageReview(
		id: string,
		updates: Partial<Omit<MessageReview, "id" | "created_at">>,
	): Promise<MessageReview | null> {
		return this.reviews.updateMessageReview(id, updates)
	}
	// ── Moderation Actions ─────────────────────────────────────────────────
	createModerationAction(
		action: Omit<ModerationAction, "id" | "created_at">,
	): Promise<ModerationAction> {
		return this.moderationActions.createModerationAction(action)
	}
	getModerationAction(id: string): Promise<ModerationAction | null> {
		return this.moderationActions.getModerationAction(id)
	}
	listModerationActions(query: {
		guildId?: string
		status?: string[]
		cursor?: string
		limit: number
	}): Promise<PageResult<ModerationAction>> {
		return this.moderationActions.listModerationActions(query)
	}
	updateModerationAction(
		id: string,
		updates: Partial<Omit<ModerationAction, "id" | "created_at">>,
	): Promise<ModerationAction | null> {
		return this.moderationActions.updateModerationAction(id, updates)
	}
	// ── Retention ──────────────────────────────────────────────────────────
	getRetentionPolicy(
		guildId: string,
		channelId?: string,
	): Promise<RetentionPolicy | null> {
		return this.retention.getRetentionPolicy(guildId, channelId)
	}
	upsertRetentionPolicy(
		policy: Omit<RetentionPolicy, "created_at" | "updated_at">,
	): Promise<RetentionPolicy> {
		return this.retention.upsertRetentionPolicy(policy)
	}
}

// ─── Singleton instance ─────────────────────────────────────────────────────
const singletonLogger = createChildLogger("message-store")

/**
 * Lazily-initialized singleton via Proxy.
 *
 * `messageStore` is imported at module level across ~30 files, long before
 * `initializeDatabase()` has been called in bootstrap.  Instead of making every
 * caller async-aware, we export a Proxy that defers MessageStore construction
 * until the first method call.
 *
 * Once created, the real store is cached — subsequent calls resolve properties
 * directly from the cached instance without re-binding or re-resolving.
 */
let _store: MessageStore | null = null

function resolveStore(): MessageStore {
	if (!_store) {
		const db = getDatabase() as unknown as NodePgDatabase<typeof schema>
		_store = new MessageStore(db, singletonLogger)
	}
	return _store
}

export const messageStore: MessageStore = new Proxy<MessageStore>(
	{} as MessageStore,
	{
		get(_, prop: string | symbol) {
			const store = resolveStore()
			const value = (store as unknown as Record<string | symbol, unknown>)[prop]
			return typeof value === "function" ? value.bind(store) : value
		},
	},
)

// Discord capture

const logger = createChildLogger("message-capture")

let _eventBroadcaster: EventBroadcaster | undefined

export function setEventBroadcaster(broadcaster: EventBroadcaster | undefined) {
	_eventBroadcaster = broadcaster
}

export interface TextCaptureTarget {
	guildId?: string
	channelId?: string
}

export interface MessageLocationInput {
	guildId?: string | null
	channelId?: string | null
}

const EXCLUDED_CHANNEL_IDS = new Set(config.EXCLUDED_CHANNEL_IDS)

const BOT_EXCLUDED_CHANNEL_IDS = new Set(config.BOT_EXCLUDED_CHANNEL_IDS)

function isBotExcludedChannel(message: Message): boolean {
	if (!message.author?.bot) return false
	const id = getParentChannelId(message) ?? message.channelId
	return id != null && BOT_EXCLUDED_CHANNEL_IDS.has(id)
}

const EXCLUDED_THREAD_IDS = new Set(config.EXCLUDED_THREAD_IDS)

function isExcludedThread(message: {
	channel?: {
		isThread?: () => boolean
		id?: string
	}
}): boolean {
	return (
		message.channel?.isThread?.() === true &&
		typeof message.channel.id === "string" &&
		EXCLUDED_THREAD_IDS.has(message.channel.id)
	)
}

function getParentChannelId(
	message: MessageLocationInput,
): string | null | undefined {
	try {
		const m = message as {
			channel?: {
				isThread?: () => boolean
				parentId?: string
			}
		}
		if (m.channel?.isThread?.() && m.channel.parentId) return m.channel.parentId
	} catch {
		// Not a thread or can't resolve — fall back to channelId
	}
	return null
}

export function shouldCaptureMessageLocation(
	message: MessageLocationInput,
	target: TextCaptureTarget,
): boolean {
	const effectiveId = getParentChannelId(message) ?? message.channelId
	if (effectiveId && EXCLUDED_CHANNEL_IDS.has(effectiveId)) return false
	if (!message.guildId || message.guildId !== target.guildId) return false
	if (target.channelId && message.channelId !== target.channelId) return false
	return true
}

function getTextCaptureTarget(): TextCaptureTarget {
	return {
		guildId: config.EFFECTIVE_TEXT_GUILD_ID,
		channelId: config.TEXT_CHANNEL_ID,
	}
}

function getTextCaptureTargets(): TextCaptureTarget[] {
	const { EFFECTIVE_MONITOR_GUILD_IDS, TEXT_CHANNEL_ID } = config
	if (EFFECTIVE_MONITOR_GUILD_IDS?.length) {
		if (TEXT_CHANNEL_ID) {
			return EFFECTIVE_MONITOR_GUILD_IDS.map((guildId: string) => ({
				guildId,
				channelId: TEXT_CHANNEL_ID,
			}))
		}
		return EFFECTIVE_MONITOR_GUILD_IDS.map((guildId: string) => ({ guildId }))
	}
	// Fallback
	const target = getTextCaptureTarget()
	return target.guildId ? [target] : []
}

function shouldCaptureForAnyTarget(
	message: MessageLocationInput,
	targets: TextCaptureTarget[],
): boolean {
	if (targets.length === 0) return false
	return targets.some((target) => shouldCaptureMessageLocation(message, target))
}

function requireMessageGuildId(message: Message): string {
	if (!message.guildId) {
		throw new Error(`Message ${message.id} is missing guildId`)
	}
	return message.guildId
}

function buildMessageRecord(
	message: Message,
	type: "text" | "edited" | "deleted",
): MessageRecord {
	const location = getMessageLocation(message)
	const metadata = getMessageMetadata(message)
	const guildId = requireMessageGuildId(message)
	const ref = message.reference
	// is_reply: type === 'REPLY' OR reference type === 'DEFAULT'
	// is_forward: reference type === 'FORWARD'
	// is_crosspost: message flags has CROSSPOSTED
	const msgType = message.type as string
	const refType = (ref?.type as string | undefined) ?? null
	const isReply =
		msgType === "REPLY" || (refType === "DEFAULT" && msgType !== "FORWARD")
			? true
			: null
	const isForward = refType === "FORWARD" ? true : null
	const isCrosspost =
		message.flags?.has(1 << 1) || msgType === "CROSSPOSTED" ? true : null
	return {
		id: message.id,
		guild_id: guildId,
		channel_id: location.channelId,
		thread_id: location.threadId,
		user_id: message.author?.id,
		username: message.author?.username,
		avatar_url: message.author?.avatarURL() || null,
		content: getDisplayContent(message),
		edited_content: null,
		created_at: message.createdTimestamp,
		edited_at: null,
		deleted_at: null,
		type,
		is_reply: isReply,
		is_forward: isForward,
		is_crosspost: isCrosspost,
		reference_message_id: ref?.messageId ?? null,
		reference_channel_id: ref?.channelId ?? null,
		reference_guild_id: ref?.guildId ?? null,
		metadata: JSON.stringify(metadata),
	}
}

function buildAttachmentRecord(
	message: Message,
	location: ReturnType<typeof getMessageLocation>,
	attachment: {
		id: string
		name: string | null
		size: number
		contentType: string | null
		url: string
	},
): AttachmentRecord {
	const guildId = requireMessageGuildId(message)
	return {
		id: attachment.id,
		message_id: message.id,
		guild_id: guildId,
		channel_id: location.channelId,
		thread_id: location.threadId,
		user_id: message.author?.id,
		filename: attachment.name || "unknown",
		size: attachment.size,
		type: attachment.contentType || "application/octet-stream",
		discord_url: attachment.url,
		uploaded_url: null,
		upload_status: "pending",
		upload_error: null,
		created_at: Date.now(),
		uploaded_at: null,
	}
}

export async function captureMessage(
	message: Message,
	type: "text" | "edited" | "deleted",
	options: {
		source?: "live" | "backlog"
	} = {},
): Promise<void> {
	const isBacklog = options.source === "backlog"
	const location = getMessageLocation(message)
	const messageRecord = buildMessageRecord(message, type)
	const attachmentRecords = Array.from(message.attachments.values()).map(
		(attachment) => buildAttachmentRecord(message, location, attachment),
	)
	// No pending message is visible until its complete attachment set commits.
	const inserted = await messageStore.upsertMessageForCapture(
		messageRecord,
		attachmentRecords,
	)
	if (!inserted) {
		return
	}
	if (_eventBroadcaster && !isBacklog) {
		_eventBroadcaster.messageCreated(messageRecord)
	}
	const attachmentUploadTasks: Promise<void>[] = []
	if (message.attachments.size > 0) {
		for (const [, attachment] of message.attachments) {
			const attachmentRecord = buildAttachmentRecord(message, location, {
				id: attachment.id,
				name: attachment.name,
				size: attachment.size,
				contentType: attachment.contentType,
				url: attachment.url,
			})
			if (!isBacklog) {
				attachmentUploadTasks.push(
					processAttachmentUpload(
						attachment.id,
						attachment.url,
						attachment.name || "unknown",
						{
							contentType: attachment.contentType ?? undefined,
							refreshDiscordUrl: async () => {
								const freshMessage = await message.channel.messages.fetch(
									message.id,
								)
								const freshAttachment = freshMessage.attachments.get(
									attachment.id,
								)
								return freshAttachment?.url ?? null
							},
						},
					).catch((err: unknown) => {
						logger.error(
							{ attachmentId: attachment.id, error: err },
							"Failed to initiate attachment upload",
						)
					}),
				)
			}
			// No attachment_created event: nothing in the dashboard renders one,
			// and the upload it would announce is already tracked in
			// `attachments.upload_status` (see the note in eventTypes.ts).
		}
	}
	// The uploads are NOT awaited here.
	//
	// `captureMessage` is awaited by the `messageCreate` handler, so awaiting
	// them blocked the Discord client's event loop for the whole download +
	// upload round trip — up to ATTACHMENT_UPLOAD_TIMEOUT_MS (30s) per file,
	// with retries. On a busy channel that is minutes during which no other
	// message event, reaction, or heartbeat is processed, and discord.js starts
	// dropping gateway dispatches. It also meant a slow upload held the
	// `messageCreate` promise open, so nothing downstream could observe that the
	// row was already safely persisted.
	//
	// The row and its attachment rows are already committed above, and each
	// upload task carries its own `.catch`, so nothing is lost by not waiting —
	// `processAttachmentUpload` records its own success/failure on the
	// attachment row.
	//
	// `messageCapture` is not called on the backlog path, which is the only
	// other caller of this function.
	if (attachmentUploadTasks.length > 0) {
		void Promise.allSettled(attachmentUploadTasks)
	}
}

export function registerMessageCapture(client: Client): void {
	const targets = getTextCaptureTargets()
	client.on("messageCreate", async (message) => {
		if (!shouldCaptureForAnyTarget(message, targets)) return
		if (isBotExcludedChannel(message)) return
		if (isExcludedThread(message)) return
		try {
			await captureMessage(message, "text")
		} catch (error) {
			logger.error(
				{
					messageId: message.id,
					error: error instanceof Error ? error.message : String(error),
				},
				"Failed to capture message",
			)
		}
	})
	client.on("messageUpdate", async (_oldMessage, newMessage) => {
		if (!shouldCaptureForAnyTarget(newMessage, targets)) return
		if (isBotExcludedChannel(newMessage as Message)) return
		if (isExcludedThread(newMessage)) return
		try {
			const existing = await messageStore.getMessageById(newMessage.id)
			if (existing) {
				const msg = newMessage as Message
				const newContent = getDisplayContent(msg)
				const existingContent = existing.edited_content ?? existing.content
				// Re-analyse changed evidence, including a changed title/description
				// inside an existing embed. Cosmetic updates remain no-ops.
				const newAttachments = Array.from(msg.attachments.values())
					.map((a) => `${a.id}:${a.size}:${a.name}`)
					.sort()
					.join(",")
				const existingAttachments = Array.from(
					getAttachmentsFromMetadata(existing.metadata),
				)
					.map((a) => `${a.id}:${a.size}:${a.name}`)
					.sort()
					.join(",")
				const newEmbeds = embedEvidenceSignature(getEmbedMetadata(msg))
				const existingEmbeds = embedEvidenceSignature(
					parseRichMessageMetadata(existing.metadata)?.embeds ?? [],
				)
				const newPoll = msg.poll ? "poll" : ""
				const existingPoll = parseRichMessageMetadata(existing.metadata)?.poll
					? "poll"
					: ""
				const newRef = msg.reference?.messageId ?? ""
				const existingRef = existing.reference_message_id ?? ""
				const mediaUnchanged =
					newAttachments === existingAttachments &&
					newEmbeds === existingEmbeds &&
					newPoll === existingPoll &&
					newRef === existingRef
				if (newContent === existingContent && mediaUnchanged) {
					logger.debug(
						{ messageId: newMessage.id },
						"messageUpdate skipped: content and evidence unchanged (cosmetic update or no-op)",
					)
					return
				}
				// Re-write the metadata so the added attachment/embed/poll/reply is
				// actually captured. Without this the row keeps describing the message
				// as it was before the edit, and the re-analysis below is asked to
				// judge evidence that is not in the row.
				const refreshedMetadata = JSON.stringify(getMessageMetadata(msg))
				const editedAt = Date.now()
				const oldContent = existing.edited_content ?? existing.content ?? ""
				// Save edit history snapshot before overwriting.
				//
				// AWAITED. It used to be fire-and-forget, so the UPDATE could land
				// first: `message_edits` is the only record of the pre-edit text, and
				// losing that race destroyed it permanently. The insert is one small
				// row and it is the point of the edit handler.
				if (oldContent) {
					try {
						await messageStore.insertMessageEdit(
							newMessage.id,
							oldContent,
							editedAt,
						)
					} catch (err: unknown) {
						logger.error(
							{ messageId: newMessage.id, error: err },
							"Failed to save edit history",
						)
					}
				}
				await messageStore.updateMessageAsEdited(
					newMessage.id,
					newContent,
					editedAt,
					refreshedMetadata,
				)
				// Re-analysis of an edited message happens because the update resets
				// the status to 'pending'; the worker picks it up from there.
				if (_eventBroadcaster) {
					_eventBroadcaster.messageUpdated({
						id: newMessage.id,
						edited_content: newContent,
						edited_at: editedAt,
						metadata: refreshedMetadata,
						type: "edited",
						// Match the DB update (updateMessageAsEdited resets analysis to
						// pending) so the live UI reflects the same state instead of
						// lingering on the stale pre-edit verdict.
						ai_status: "pending",
						ai_moderation_flags: null,
						ai_moderation_score: null,
						ai_analysis: null,
						ai_categories: null,
						ai_confidence: null,
						ai_analyzed_at: null,
						ai_error: null,
					})
				}
			} else if (newMessage.author) {
				await captureMessage(newMessage as Message, "text")
			}
		} catch (error) {
			logger.error(
				{
					messageId: newMessage.id,
					error: error instanceof Error ? error.message : String(error),
				},
				"Failed to capture message update",
			)
		}
	})
	client.on("messageDelete", async (message) => {
		if (!shouldCaptureForAnyTarget(message, targets)) return
		if (!message.author) return
		if (isExcludedThread(message)) return
		// The same exclusion messageCreate applies. Without it a bot message
		// deleted inside a bot-excluded channel was marked deleted even though it
		// was never captured, so the dashboard showed a deletion for a message
		// that did not exist in its own data.
		//
		// messageDelete yields a PartialMessage; the `message.author` guard above
		// is the same narrowing the other handlers rely on.
		if (isBotExcludedChannel(message as Message)) return
		try {
			const deletedAt = Date.now()
			await messageStore.updateMessageAsDeleted(message.id, deletedAt)
			if (_eventBroadcaster) {
				_eventBroadcaster.messageDeleted({
					id: message.id,
					deleted_at: deletedAt,
				})
			}
		} catch (error) {
			logger.error(
				{
					messageId: message.id,
					error: error instanceof Error ? error.message : String(error),
				},
				"Failed to capture message deletion",
			)
		}
	})
}

export type {
	AIStatus,
	AnalysisQueueStatus,
	AnalysisResult,
	AttachmentRecord,
	BroadcasterClient,
	DashboardMessage,
	MessageQuery,
	MessageRecord,
	MessageReview,
	ModerationAction,
	ModerationActionType,
	ModerationBroadcaster,
	PageResult,
	RetentionPolicy,
	ReviewStatus,
	RoleMetadata,
	UserMetadata,
}
