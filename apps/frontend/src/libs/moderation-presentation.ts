import type { IVerdictFields } from "./types"

const NAME_CATEGORIES = new Set(["offensive_nickname", "offensive_username"])

/** Read the two moderation targets without treating a name violation as message deletion. */
export function moderationTargets(message: IVerdictFields) {
	const categories = message.verdict_categories?.length
		? message.verdict_categories
		: (message.verdict_flags ?? []).filter(
				(flag) => !flag.startsWith("analysis_"),
			)
	const flagged = message.verdict_status === "deleted"
	const nickname = flagged && categories.some((c) => NAME_CATEGORIES.has(c))
	const content =
		flagged && (!nickname || categories.some((c) => !NAME_CATEGORIES.has(c)))
	return { nickname, content }
}

export interface AnalysisSection {
	title: string
	text: string
	status?: "clean" | "deleted" | "skipped"
}

/** Legacy verdicts remain a single analysis; new verdicts expose each lane. */
export function moderationAnalysis(message: IVerdictFields): AnalysisSection[] {
	const analysis = message.verdict_analysis
	if (!analysis) return []
	const separator = analysis.lastIndexOf("\nNickname: ")
	if (
		message.verdict_status === "error" ||
		!message.verdict_flags?.includes("analysis_separated") ||
		!analysis.startsWith("Pesan: ") ||
		separator < 0
	) {
		return [{ title: "Analysis", text: analysis }]
	}
	const targets = moderationTargets(message)
	const nickname = analysis.slice(separator + "\nNickname: ".length).trim()
	return [
		{
			title: "Message analysis",
			text: analysis.slice("Pesan: ".length, separator).trim(),
			status: targets.content ? "deleted" : "clean",
		},
		{
			title: "Nickname analysis",
			text: nickname,
			status:
				nickname.startsWith("Pemeriksaan nickname dilewati:") ||
				nickname.startsWith("Nama tidak tersedia;")
					? "skipped"
					: targets.nickname
						? "deleted"
						: "clean",
		},
	]
}

export interface EnforcementCopy {
	headline: string
	description: string
	reasonHeading: string
}

/** An action log records execution, which can target either the name or message. */
export function enforcementCopy(
	actionType: string,
	status: string,
): EnforcementCopy {
	const nickname = actionType === "reset_nickname"
	const target = nickname ? "Nickname reset" : "Deletion"
	if (status === "failed")
		return {
			headline: `${target} failed`,
			description: nickname
				? "The server nickname could not be changed."
				: "The message could not be deleted.",
			reasonHeading: nickname
				? "Why this nickname was flagged"
				: "Why this message was flagged",
		}
	if (status !== "executed")
		return {
			headline: `${target} queued`,
			description: nickname
				? "The server nickname is waiting to be reset."
				: "Message deletion is pending.",
			reasonHeading: nickname
				? "Why this nickname was flagged"
				: "Why this message was flagged",
		}
	return {
		headline: nickname ? "Nickname reset" : "Removed",
		description: nickname
			? "The server nickname was reset."
			: "The message was deleted.",
		reasonHeading: nickname
			? "Why this nickname was reset"
			: "Why this message was removed",
	}
}
