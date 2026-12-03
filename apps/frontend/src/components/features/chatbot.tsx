import { cn } from "cn"
import { Send, Trash2, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import {
	Live2DAvatar,
	type Live2DMood,
} from "#/components/features/chatbot-live2d"
import { Markdown } from "#/components/features/markdown"
import { Button } from "#/components/ui/button"
import { Textarea } from "#/components/ui/textarea"
import { useAction } from "#/hooks/use-action"
import { useChatbotUserId } from "#/hooks/use-chatbot-user"
import { useIsMobile } from "#/hooks/use-mobile"
import { browserApi } from "#/libs/api/browser"
import type { IChatbotTurn } from "#/libs/types"

interface IChatMessage {
	id: string
	role: "user" | "bot"
	text: string
}

export const ASSISTANT_NAME = "Kai"

const MOOD_LABEL: Record<Live2DMood, string> = {
	idle: "Online",
	// NOT "Mendengarkan": there is no microphone, and the label would promise
	// voice input. This state is "you are writing a message".
	typing: "Siap",
	thinking: "Mencari",
	error: "Koneksi bermasalah",
}

/**
 * The three questions the assistant can actually answer, offered as openers.
 *
 * A blank panel with a one-line hint asks the reader to invent a question about
 * a system they just arrived at. These are the tool surface restated as
 * sentences: search, a member's record, a channel's character.
 */
const OPENERS = [
	"Apa yang baru dihapus hari ini?",
	"Siapa yang paling sering kena hapus?",
	"Channel mana yang paling ramai?",
] as const

/**
 * Floating moderator assistant, with a Live2D character.
 *
 * The backend exposes a tool-calling chatbot over oRPC (search messages, read
 * a user profile, read channel culture, get server stats). Each turn is stored
 * server-side against a per-browser actor id, so history survives a reload.
 *
 * WHY A CHARACTER: the panel was a header, a grey transcript and an input — the
 * same box as every support widget, and nothing on it said which of the three
 * states it was in. `Live2DAvatar` reports state instead of decorating: it
 * listens while you type, thinks while the tool loop runs, and looks unwell when
 * the turn fails. It is a real Cubism model, loaded lazily on first open — see
 * `chatbot-live2d.tsx` for the licence, the load order and the framing.
 *
 * MOBILE NOTE: the launcher is `bottom-safe-launcher`, which lifts it above the
 * mobile dock. The previous version sat at `bottom-5` with a higher z-index and
 * physically covered the right-hand dock items, making them untappable.
 */
export function Chatbot() {
	const [open, setOpen] = useState(false)
	const [messages, setMessages] = useState<IChatMessage[]>([])
	const [draft, setDraft] = useState("")
	const [clearError, setClearError] = useState<string | null>(null)
	const userId = useChatbotUserId()
	const isMobile = useIsMobile()
	const scrollRef = useRef<HTMLDivElement>(null)

	const send = useAction(async (text: string) => {
		if (!userId) throw new Error("The chatbot is still starting. Try again.")
		const response = (await browserApi.chatbot.chat({
			message: text,
			userId,
		})) as { response: string; timestamp: string }

		return response.response
	})

	// One mood for the character, derived from what the panel is doing. Order
	// matters: a failure outranks a pending turn, because the pending state ends
	// and the error does not.
	const mood: Live2DMood = send.error
		? "error"
		: send.isPending
			? "thinking"
			: draft.trim().length > 0
				? "typing"
				: "idle"

	// Load history when the panel is first opened, not on mount: most visitors
	// never open it and the request is wasted for them.
	useEffect(() => {
		if (!open || !userId) return
		let cancelled = false

		void (async () => {
			try {
				const result = (await browserApi.chatbot.history({
					limit: 50,
					userId,
				})) as { history: IChatbotTurn[] }
				if (cancelled) return
				setMessages(
					result.history.flatMap((turn) => [
						{
							id: `${turn.id}-user`,
							role: "user" as const,
							text: turn.user_message,
						},
						{
							id: `${turn.id}-bot`,
							role: "bot" as const,
							text: turn.bot_response,
						},
					]),
				)
			} catch {
				// A failed history load is not worth interrupting the user over; they
				// can still chat, they just start with an empty panel.
			}
		})()

		return () => {
			cancelled = true
		}
	}, [open, userId])

	// Keep the transcript pinned to the newest message.
	//
	// `scrollRef.current` is a DOM node the exhaustive-deps rule cannot see a
	// dependency in, so "something was appended" is tracked as explicit state
	// rather than satisfying the rule with an empty array — which would compile
	// and then silently never scroll again.
	//
	// No `open` in the deps on purpose: when the panel opens with no messages,
	// history loads a moment later and THAT is what sets the id and scrolls. When
	// it reopens with messages already loaded, the scroll position is already at
	// the bottom, so there is nothing to do.
	const [lastMessageId, setLastMessageId] = useState<string | null>(null)

	useEffect(() => {
		setLastMessageId(messages.at(-1)?.id ?? null)
	}, [messages])

	useEffect(() => {
		if (lastMessageId === null) return
		scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
	}, [lastMessageId])

	const submit = useCallback(async () => {
		const text = draft.trim()
		if (!userId || !text || send.isPending) return

		const userMessage: IChatMessage = {
			id: `local-${Date.now()}`,
			role: "user",
			text,
		}
		setMessages((prev) => [...prev, userMessage])
		setDraft("")

		const answer = await send.run(text)
		if (answer) {
			setMessages((prev) => [
				...prev,
				{ id: `local-${Date.now()}-a`, role: "bot", text: answer },
			])
		}
	}, [draft, send, userId])

	const clear = useCallback(async () => {
		if (!userId) return
		try {
			await browserApi.chatbot.clearHistory({ userId })
			setMessages([])
			setClearError(null)
			send.reset()
		} catch (error) {
			setClearError(
				error instanceof Error
					? error.message
					: "Could not clear conversation.",
			)
		}
	}, [userId, send])

	if (!open) {
		return (
			<button
				type="button"
				onClick={() => setOpen(true)}
				aria-label={`Open ${ASSISTANT_NAME}, the moderation assistant`}
				className={cn(
					"glass bottom-safe-launcher fixed right-4 z-40 flex items-center gap-2",
					"h-11 rounded-full pr-4 pl-2",
					"shadow-lg transition-transform hover:scale-105",
					"focus-visible:outline-2 focus-visible:outline-offset-2",
					"focus-visible:outline-signal",
				)}
			>
				{/* A live dot rather than a portrait: the launcher is closed, so the
				    model is not mounted and there is nothing to show but the fact that
				    the assistant is there and reachable. */}
				<span className="chatbot-launcher-dot" aria-hidden />
				<span className="text-xs font-medium text-ink">{ASSISTANT_NAME}</span>
			</button>
		)
	}

	return (
		<div
			className={cn(
				"glass fixed right-4 z-50 flex w-[min(23rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl",
				"bottom-safe-launcher max-h-[min(36rem,80dvh)]",
			)}
			role="dialog"
			aria-label={`${ASSISTANT_NAME}, the moderation assistant`}
		>
			{/* The stage is the character's home. It sits above the transcript and
			    carries the name and the state, so the panel opens on a face rather
			    than on a row of chrome. */}
			<div className="chatbot-stage">
				<Live2DAvatar mood={mood} />
				<div className="chatbot-stage-bar">
					<div className="min-w-0">
						<p className="text-sm leading-tight font-medium text-ink">
							{ASSISTANT_NAME}
						</p>
						<p className="field-label leading-tight">{MOOD_LABEL[mood]}</p>
					</div>
					<div className="ml-auto flex items-center gap-1">
						{/* 44px below `sm`, the primitive's own `size-6` above it. The panel
						    is fixed-position and covers the full width on a phone, so these
						    two controls are the only way out of it — the same touch
						    treatment topbar, mode-toggle and the pickers already apply. */}
						<Button
							variant="ghost"
							size="icon-xs"
							onClick={clear}
							aria-label="Clear conversation"
							disabled={messages.length === 0}
							className="min-h-11 min-w-11 sm:min-h-6 sm:min-w-6"
						>
							<Trash2 aria-hidden />
						</Button>
						<Button
							variant="ghost"
							size="icon-xs"
							onClick={() => setOpen(false)}
							aria-label="Close assistant"
							className="min-h-11 min-w-11 sm:min-h-6 sm:min-w-6"
						>
							<X aria-hidden />
						</Button>
					</div>
				</div>
			</div>

			<div
				ref={scrollRef}
				className="flex-1 space-y-3 overflow-y-auto px-3 py-3"
				aria-live="polite"
			>
				{messages.length === 0 && (
					<div className="chatbot-empty flex flex-col gap-2 py-1 text-left">
						<p className="text-xs text-ink-muted">
							Riwayat pesan, profil member, karakter channel, atau statistik
							server.
						</p>
						<ul className="flex w-full flex-col gap-1.5">
							{OPENERS.map((opener) => (
								<li key={opener}>
									<button
										type="button"
										onClick={() => setDraft(opener)}
										className={cn(
											"chatbot-opener w-full px-2.5 py-2 text-left text-xs text-ink-soft",
											"min-h-11 transition-colors hover:text-ink",
										)}
									>
										{opener}
									</button>
								</li>
							))}
						</ul>
					</div>
				)}

				{messages.map((message) => (
					<div
						key={message.id}
						className={cn(
							"chatbot-turn",
							message.role === "user"
								? "chatbot-turn-user ml-8"
								: "chatbot-turn-bot mr-4",
						)}
					>
						{message.role === "bot" ? (
							<Markdown compact>{message.text}</Markdown>
						) : (
							<p className="text-sm break-words text-ink-soft">
								{message.text}
							</p>
						)}
					</div>
				))}

				{/* The pending state is the character thinking, with the word beside
				    it. A bare "Thinking…" line left the panel looking stalled. */}
				{send.isPending && (
					<p className="text-xs text-ink-faint">
						{ASSISTANT_NAME} sedang mencari…
					</p>
				)}

				{send.error && (
					<p className="chatbot-error" role="alert">
						{send.error.message}
					</p>
				)}
				{clearError && (
					<p className="chatbot-error" role="alert">
						{clearError}
					</p>
				)}
			</div>

			<form
				className="chatbot-compose flex items-end gap-2 px-3 py-2.5"
				onSubmit={(event) => {
					event.preventDefault()
					void submit()
				}}
			>
				<Textarea
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter" && !event.shiftKey && !isMobile) {
							event.preventDefault()
							void submit()
						}
					}}
					placeholder={`Tanya ${ASSISTANT_NAME}…`}
					rows={1}
					aria-label="Message"
					className="min-h-9 resize-none"
				/>
				<Button
					type="submit"
					size="icon-sm"
					disabled={!userId || send.isPending || draft.trim().length === 0}
					aria-label="Send"
					className="min-h-11 min-w-11 sm:min-h-7 sm:min-w-7"
				>
					<Send aria-hidden />
				</Button>
			</form>
		</div>
	)
}
