import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import {
	enforcementCopy,
	moderationAnalysis,
	moderationTargets,
} from "#/libs/moderation-presentation"
import type { IMessage } from "#/libs/types"
import { MessageFeedCard } from "./message-feed-card"
import { ChannelPicker, GuildPicker } from "./pickers"
import { RecordSlip, RecordSlipCompact } from "./verdict-slip"

function message(overrides: Partial<IMessage> = {}): IMessage {
	return {
		id: "m1",
		guild_id: "g1",
		channel_id: "c1",
		thread_id: null,
		user_id: "u1",
		username: "budi",
		server_nick: "Budi",
		avatar_url: null,
		content: "Halo semua",
		edited_content: null,
		created_at: 1000,
		edited_at: null,
		deleted_at: null,
		type: "DEFAULT",
		metadata: null,
		is_reply: false,
		is_forward: false,
		is_crosspost: false,
		reference_message_id: null,
		reference_channel_id: null,
		reference_guild_id: null,
		ai_status: "analyzed",
		verdict_status: "deleted",
		verdict_categories: ["offensive_nickname"],
		verdict_flags: ["offensive_nickname", "analysis_separated"],
		verdict_analysis: "Pesan: Sapaan biasa.\nNickname: Nama mengandung hinaan.",
		...overrides,
	}
}
function text(html: string) {
	return html
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim()
}

describe("message and nickname presentation", () => {
	it("shows a name-only violation without saying the message was deleted", () => {
		const html = renderToStaticMarkup(
			<MessageFeedCard message={message()} now={2000} />,
		)
		const visible = text(html)
		expect(visible).toContain("Nickname flagged")
		expect(visible).toContain("Message kept")
		expect(visible).toContain("Message analysis Clean")
		expect(visible).toContain("Nickname analysis Flagged")
		expect(visible).not.toContain("Deleted by bot")
		expect(visible).not.toContain("analysis_separated")
	})

	it.each([
		[["harassment"], true, false],
		[["harassment", "offensive_nickname"], true, true],
		[["offensive_nickname"], false, true],
	] as const)(
		"keeps decisions separate for %s",
		(categories, content, nickname) => {
			const m = message({ verdict_categories: [...categories] })
			expect(moderationTargets(m)).toEqual({ content, nickname })
			expect(moderationAnalysis(m).map((s) => s.status)).toEqual([
				content ? "deleted" : "clean",
				nickname ? "deleted" : "clean",
			])
		},
	)

	it("renders administrator exemption as skipped, not a clean name judgement", () => {
		const m = message({
			verdict_status: "clean",
			verdict_categories: [],
			verdict_analysis:
				"Pesan: Sapaan biasa.\nNickname: Pemeriksaan nickname dilewati: administrator atau role pengecualian.",
		})
		const visible = text(
			renderToStaticMarkup(<MessageFeedCard message={m} now={2000} />),
		)
		expect(visible).toContain("Nickname analysis Skipped")
		expect(visible).not.toContain("Nickname analysis Clean")
		expect(visible).not.toContain("Nickname flagged")
	})

	it("does not invent separate verdicts for legacy or failed analysis", () => {
		for (const verdict_status of ["deleted", "error"] as const) {
			const m = message({
				verdict_status,
				verdict_flags: [],
				verdict_analysis: "Penjelasan lama tanpa dua pemeriksaan.",
			})
			expect(moderationAnalysis(m)).toEqual([
				{ title: "Analysis", text: m.verdict_analysis },
			])
		}
	})
})

describe("nickname action records", () => {
	it.each(["executed", "failed", "pending"])(
		"labels %s nickname actions without claiming message removal",
		(status) => {
			const outcome = enforcementCopy("reset_nickname", status)
			const verdict = status === "failed" ? "error" : "deleted"
			const html = renderToStaticMarkup(
				<RecordSlip
					caseId="case-1"
					channel="member"
					verdict={verdict}
					outcome={outcome}
					message="Halo"
					reason="Nama melanggar aturan."
					clause="Name policy"
					evidence={[]}
					confidence={0.9}
					threshold={undefined}
					decidedAt="now"
				/>,
			)
			const compact = renderToStaticMarkup(
				<RecordSlipCompact
					caseId="case-1"
					channel="member"
					verdict={verdict}
					summary="Halo"
					decidedAt="now"
					onSelect={() => {}}
					isActive={false}
					statusLabel={outcome.headline}
				/>,
			)
			expect(text(html)).toContain(outcome.headline)
			expect(text(compact)).toContain(outcome.headline)
			expect(text(html)).toContain("Nama melanggar aturan.")
			expect(text(html)).not.toContain("Why this message was removed")
			expect(text(html)).not.toContain("The model could not read this message")
			expect(text(compact)).not.toContain("Removed")
		},
	)
})

describe("scope labels before portal items mount", () => {
	it("renders the selected guild label instead of its id", () => {
		const html = renderToStaticMarkup(
			<GuildPicker
				guilds={[{ id: "1206212469148749834", name: "Community", icon: null }]}
				value="1206212469148749834"
				onChange={() => {}}
			/>,
		)
		expect(text(html)).toContain("Community")
		expect(text(html)).not.toContain("1206212469148749834")
	})
	it("renders All channels instead of the sentinel", () => {
		const html = renderToStaticMarkup(
			<ChannelPicker channels={[]} value={null} onChange={() => {}} />,
		)
		expect(text(html)).toContain("All channels")
		expect(text(html)).not.toContain("__all__")
	})
})
