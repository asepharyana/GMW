import { cn } from "cn"
import { useState } from "react"
import { MessageMedia } from "#/components/features/message-media"
import { Badge, type TTone } from "#/components/ui/tone"
import {
	pipelineLabelFor,
	pipelineTone,
	deletedBy as resolveDeletedBy,
	verdictLabel,
	verdictTone,
} from "#/libs/ai-status"
import { formatRelative, messageBody } from "#/libs/format"
import { readEmbeds, readMessageMedia } from "#/libs/message-metadata"
import {
	moderationAnalysis,
	moderationTargets,
} from "#/libs/moderation-presentation"
import type { IMessage, TVerdictStatus } from "#/libs/types"

/**
 * Message row for the live feed and the enforcement log.
 *
 * Shows BOTH state axes explicitly, because collapsing them is the bug that
 * made "still queued" indistinguishable from "judged clean":
 *
 *   - the VERDICT pill  (clean / deleted / error / unjudged)
 *   - the PIPELINE pill (queued / analyzing / analyzed / retrying / abandoned)
 *
 * An unjudged message is visually neutral, never green.
 */
function EmbeddedPreview({ message }: { message: IMessage }) {
	const content = message.edited_content ?? message.content
	const body = messageBody(content.trim())
	const { attachments, stickers } = readMessageMedia(content, message.metadata)
	const embeds = readEmbeds(message.metadata)
	return (
		<>
			{body && (
				<p className="mt-2 text-base leading-relaxed break-words whitespace-pre-wrap text-ink">
					{body}
				</p>
			)}
			<MessageMedia attachments={attachments} stickers={stickers} />
			{embeds.map(
				(embed, index) =>
					(embed.title || embed.description) && (
						<div
							key={`${embed.url ?? "embed"}-${index}`}
							className="hud-card mt-2 px-3 py-2.5"
						>
							{embed.provider?.name && (
								<p className="field-label">{embed.provider.name}</p>
							)}
							{embed.url && (
								<a
									href={embed.url}
									target="_blank"
									rel="noreferrer noopener"
									className="block truncate font-mono text-micro text-ink-muted hover:underline"
								>
									{embed.url}
								</a>
							)}
							{embed.title && (
								<p className="text-sm font-medium break-words text-ink">
									{embed.title}
								</p>
							)}
							{embed.description && (
								<p className="mt-0.5 text-xs break-words text-ink-muted line-clamp-4">
									{embed.description}
								</p>
							)}
						</div>
					),
			)}
			{!body && !attachments.length && !stickers.length && !embeds.length && (
				<p className="mt-2 text-ink-muted">—</p>
			)}
		</>
	)
}

export function MessageFeedCard({
	message,
	showPipeline = true,
	now,
}: {
	message: IMessage
	showPipeline?: boolean
	now?: number
}) {
	const verdict = (message.verdict_status ?? "unjudged") as
		| TVerdictStatus
		| "unjudged"
	const targets = moderationTargets(message)
	const sections = moderationAnalysis(message)
	const deleted = message.deleted_at != null
	// Discord's messageDelete fires for moderator AND bot deletions alike, so
	// deleted_at alone cannot say which happened. The enforcer's state can.
	const deletedBy = resolveDeletedBy(message)
	const edited = message.edited_at != null

	// The node on the wire carries the verdict, so a column of fifty can be
	// scanned on the nodes alone. A message with no verdict is hollow unless it is
	// still in the queue, where it takes the live lime: waiting is not deciding.
	const inQueue =
		message.ai_status === "pending" || message.ai_status === "claimed"
	const nodeTone =
		verdict === "deleted"
			? "wire-node-deleted"
			: verdict === "clean"
				? "wire-node-clean"
				: verdict === "error"
					? "wire-node-error"
					: inQueue
						? "wire-node-live"
						: ""

	return (
		// A two-column entry: the time in a gutter, the message on the wire. The
		// right column is pulled out over the entry's own padding (`-my-4`) and
		// padded back in, so its left rule runs unbroken from one entry into the
		// next instead of stopping at each one.
		<article className="msg-feed-card grid grid-cols-[4rem_minmax(0,1fr)] gap-x-4 border-b border-hairline py-4 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-x-6">
			<p className="pt-1 text-right font-mono text-micro-lg text-ink-muted">
				{formatRelative(message.created_at, now)}
			</p>

			<div className="relative -my-4 min-w-0 border-l-2 border-rule py-4 pl-5 sm:pl-7">
				<span className={cn("wire-node", nodeTone)} aria-hidden />

				<div className="flex flex-wrap items-center gap-2">
					<Avatar
						src={message.avatar_url}
						name={message.server_nick ?? message.username}
					/>
					<span className="truncate text-sm font-bold text-ink">
						{message.server_nick ?? message.username}
					</span>
					<span
						className="truncate font-mono text-micro text-ink-faint"
						title="Discord user ID of the author (not the message ID)"
					>
						user {message.user_id}
					</span>
				</div>

				<EmbeddedPreview message={message} />

				<div className="mt-3 flex flex-wrap items-center gap-1.5">
					{/* The verdict pill is only meaningful once a verdict row exists. A
            message that was skipped, or is still queued, has no verdict at
            all — showing "Unjudged" there claimed the worker had looked and
            found nothing, which is a different statement from "never ran". */}
					{verdict !== "unjudged" && (
						<Badge tone={verdictTone(verdict)}>
							{targets.nickname && !targets.content
								? "Nickname flagged"
								: verdictLabel(verdict)}
						</Badge>
					)}

					{showPipeline && (
						<Badge tone={pipelineTone(message.ai_status)}>
							{pipelineLabelFor(message)}
						</Badge>
					)}

					{deletedBy !== null && (
						<Badge tone={deletedBy === "bot" ? "danger" : "neutral"}>
							{deletedBy === "bot" ? "Deleted by bot" : "Deleted by moderator"}
						</Badge>
					)}
					{edited && !deleted && <Badge tone="neutral">Edited</Badge>}
					{targets.nickname && !targets.content && !deleted && (
						<Badge tone="positive">Message kept</Badge>
					)}
					{targets.nickname && targets.content && (
						<Badge tone="danger">Nickname flagged</Badge>
					)}

					{(message.verdict_flags ?? [])
						.filter(
							(flag) =>
								flag !== "analysis_separated" &&
								flag !== "linked_media_analyzed",
						)
						.slice(0, 3)
						.map((flag) => (
							<span key={flag} className="verdict-chip text-ink-muted">
								{flag}
							</span>
						))}
				</div>

				{sections.map((section) => (
					<details
						key={section.title}
						className={cn(
							"group/analysis mt-3 border-l-4 bg-surface px-3 py-2",
							(section.status ?? verdict) === "deleted"
								? "border-vermilion"
								: "border-ink-faint",
						)}
					>
						<summary className="cursor-pointer list-none text-xs text-ink-muted transition-colors hover:text-ink-soft marker:content-none [&::-webkit-details-marker]:hidden">
							<span className="flex items-center justify-between gap-2">
								<span className="field-label">{section.title}</span>
								{section.status && (
									<Badge
										tone={
											section.status === "skipped"
												? "neutral"
												: verdictTone(section.status)
										}
									>
										{section.status === "skipped"
											? "Skipped"
											: verdictLabel(section.status)}
									</Badge>
								)}
							</span>
							<span className="mt-1 line-clamp-2 whitespace-pre-wrap break-words group-open/analysis:hidden">
								{section.text}
							</span>
						</summary>
						<p className="mt-2 text-xs text-ink-soft whitespace-pre-wrap break-words">
							{section.text}
						</p>
					</details>
				))}
			</div>
		</article>
	)
}

/**
 * Avatar with a text fallback.
 *
 * Discord CDN URLs are already allow-listed in `next.config.ts`; `unoptimized`
 * is set because these are small, already-CDN-cached images where the Next
 * image optimizer would add a hop for no benefit.
 *
 * The fallback's dimensions travel as `--avatar-size` rather than inline
 * `width`/`height`, because the design gate forbids inline width/height and the
 * value is genuinely per-instance. `.avatar-fallback` in styles.css reads the
 * variable.
 */
export function Avatar({
	src,
	name,
	size = 24,
}: {
	src: string | null | undefined
	name: string
	size?: number
}) {
	const [failed, setFailed] = useState(false)
	const initials = name.slice(0, 2).toUpperCase() || "??"

	if (!src || failed) {
		return (
			<span
				className="avatar-fallback flex shrink-0 items-center justify-center rounded-full bg-surface-2 font-mono text-micro text-ink-muted"
				style={{ "--avatar-size": `${size}px` } as React.CSSProperties}
				aria-hidden
			>
				{initials}
			</span>
		)
	}

	return (
		// Plain <img>, not next/image: avatars come straight from Discord's CDN
		// and are tiny, so the optimizer would add a hop and a server round trip
		// for no benefit. `unoptimized` already told Next to pass these through
		// untouched, so behaviour is identical minus the wrapper.
		<img
			src={src}
			alt=""
			width={size}
			height={size}
			onError={() => setFailed(true)}
			className="shrink-0 rounded-full"
		/>
	)
}

export type { TTone }
