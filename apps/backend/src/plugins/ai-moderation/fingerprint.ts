/** ai-moderation media fingerprints: stable identity for an attachment. */

import { createHash } from "node:crypto"
import type { Message } from "discord.js-selfbot-v13"
import {
	extractMessageMediaEvidence,
	extractPostedUrls,
	hasSuppressedEmbeds,
} from "../message-capture/index.js"

export interface MediaItem {
	readonly url: string
	readonly fingerprint: string
}

export interface AttachmentMediaInput {
	readonly discord_url: string | null
	readonly type?: string | null
	readonly filename?: string | null
	readonly size?: number | null
}

export function isVisionCapable(
	contentType: string | null | undefined,
	url?: string | null,
): boolean {
	const type = (contentType ?? "").toLowerCase().split(";")[0].trim()
	if (type.startsWith("image/")) {
		return !type.includes("svg") && !type.includes("avif")
	}
	if (type) return false
	const ext = (url ?? "")
		.split("?")[0]
		.split("#")[0]
		.split(".")
		.pop()
		?.toLowerCase()
	return ext
		? ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)
		: false
}

export function normalizeFilename(raw: string): string {
	const basename = raw.split("/").pop()?.split("\\").pop() ?? ""
	return basename.trim().toLowerCase()
}

export function cleanMediaUrl(rawUrl: string): string {
	try {
		const url = new URL(rawUrl.trim())
		url.hash = ""
		// Only Discord's expiring signatures are safe to ignore. Other query
		// parameters (and path casing) can identify different image content.
		if (
			url.hostname === "cdn.discordapp.com" ||
			url.hostname === "media.discordapp.net"
		) {
			for (const key of ["ex", "is", "hm"]) url.searchParams.delete(key)
		}
		return url.toString()
	} catch {
		return rawUrl.trim()
	}
}

export function computeAttachmentFingerprint(
	_filename: string | null | undefined,
	_size: number | null | undefined,
	url: string | null | undefined,
): string | null {
	// Filename + byte length is not a content hash. Distinct uploads often
	// share both, so using them can copy descriptions AND deletion verdicts.
	if (!url) return null
	const cleanUrl = cleanMediaUrl(url)
	// Versioning also bypasses persisted descriptions from the unsafe keys.
	return cleanUrl.length > 0 ? `v2:url:${cleanUrl}` : null
}

export function computeStickerFingerprint(url: string): string {
	return `v2:url:${cleanMediaUrl(url)}`
}

export function computeEmojiFingerprint(url: string): string {
	return `v2:url:${cleanMediaUrl(url)}`
}

export function extractMediaItems(
	attachments: ReadonlyArray<AttachmentMediaInput>,
	metadata?: string | null,
	content?: string | null,
): MediaItem[] {
	const items: MediaItem[] = []
	const seenFingerprints = new Set<string>()
	for (const a of attachments) {
		if (!a.discord_url || !isVisionCapable(a.type, a.discord_url)) continue
		const fp = computeAttachmentFingerprint(a.filename, a.size, a.discord_url)
		if (!fp || seenFingerprints.has(fp)) continue
		seenFingerprints.add(fp)
		items.push({ url: a.discord_url, fingerprint: fp })
	}
	if (metadata) {
		const { stickers, customEmojis } = extractMessageMediaEvidence(metadata)
		for (const s of stickers) {
			if (!s.url) continue
			const fp = computeStickerFingerprint(s.url)
			if (seenFingerprints.has(fp)) continue
			seenFingerprints.add(fp)
			items.push({ url: s.url, fingerprint: fp })
		}
		for (const e of customEmojis) {
			if (!e.url) continue
			const fp = computeEmojiFingerprint(e.url)
			if (seenFingerprints.has(fp)) continue
			seenFingerprints.add(fp)
			items.push({ url: e.url, fingerprint: fp })
		}
	}
	for (const url of linkedImageUrls(content, metadata)) {
		const fingerprint = computeStickerFingerprint(url)
		if (seenFingerprints.has(fingerprint)) continue
		seenFingerprints.add(fingerprint)
		items.push({ url, fingerprint })
	}
	return items
}

/** Direct image links and Discord's resolved visual previews use the same vision pass. */
export function linkedImageUrls(
	content?: string | null,
	metadata?: string | null,
): string[] {
	const urls = extractPostedUrls(content).filter((url) =>
		isVisionCapable(null, url),
	)
	if (!hasSuppressedEmbeds(metadata)) {
		for (const embed of extractMessageMediaEvidence(metadata).embeds) {
			if (embed.image) urls.push(embed.image)
			else if (embed.thumbnail) urls.push(embed.thumbnail)
		}
	}
	return [...new Set(urls)].filter((url) => /^https?:\/\//i.test(url))
}

export function mediaSignature(items: readonly MediaItem[]): string {
	if (items.length === 0) return ""
	return items
		.map((i) => i.fingerprint)
		.sort()
		.join("|")
}
