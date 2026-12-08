import { cn } from "cn"
import { useUserDaySummaries } from "#/hooks/use-data"
import { formatDay, formatNumber } from "#/libs/format"

/**
 * "Ringkasan harian" — the member's last few days, on a moderation record.
 *
 * ## Why this replaced the precedent panel
 *
 * The old panel searched a Hindsight bank for semantically similar verdicts and
 * cost a second service, an embedding endpoint and a reranker to do it. This
 * asks the question the panel was really there to answer — "what has this
 * person been doing here" — from one stored sentence per day, which the
 * summariser already wrote.
 *
 * ## Three states, never collapsed into one
 *
 * `summaries` empty means no summary row exists in the window: the member did
 * not post, or the summariser has not reached those days yet. It does NOT mean
 * the member was clean, and the panel says exactly that. A pending first load
 * is a third state and gets its own line, so "still loading" never reads as
 * "no activity".
 *
 * The counts travel with the sentence on purpose: the model wrote prose about
 * numbers the database counted, and showing both lets a reader check the one
 * against the other instead of trusting the prose.
 */

const DAYS = 7

export function UserSummaryPanel({
	userId,
	guildId,
	className,
}: {
	userId: string
	guildId?: string
	className?: string
}) {
	const { data, isLoading, error } = useUserDaySummaries(userId, guildId, DAYS)
	const summaries = data?.summaries ?? []

	return (
		<div className={cn("mt-6 border-t border-hairline pt-4", className)}>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="field-label">Ringkasan harian</p>
				<p className="font-mono text-micro text-ink-faint">
					{DAYS} hari terakhir
				</p>
			</div>

			{isLoading ? (
				<p className="mt-3 text-xs text-ink-muted">Memuat ringkasan…</p>
			) : error ? (
				<p className="mt-3 text-xs text-ink-muted">
					Ringkasan harian tidak bisa dibaca saat ini. Ini bukan berarti anggota
					ini tidak punya aktivitas.
				</p>
			) : summaries.length === 0 ? (
				<p className="mt-3 text-xs text-ink-muted">
					Belum ada ringkasan untuk anggota ini dalam {DAYS} hari terakhir.
					Artinya tidak ada aktivitas yang tercatat atau belum diringkas — bukan
					berarti tidak ada pelanggaran.
				</p>
			) : (
				<ul className="mt-3 space-y-4">
					{summaries.map((row) => (
						<li key={`${row.userId}-${row.day}`} className="text-xs">
							<div className="flex flex-wrap items-baseline gap-x-2">
								<p className="font-mono text-micro text-ink-faint">
									{formatDay(row.day)}
								</p>
								<p className="font-mono text-micro text-ink-faint">
									{formatNumber(row.messageCount)} pesan
									{row.deletedCount > 0
										? ` · ${formatNumber(row.deletedCount)} dihapus`
										: ""}
									{row.errorCount > 0
										? ` · ${formatNumber(row.errorCount)} gagal dinilai`
										: ""}
								</p>
							</div>
							<p className="mt-1 leading-relaxed text-ink-muted">
								{row.summary}
							</p>
							{row.topCategories.length > 0 && (
								<p className="mt-1 font-mono text-micro text-ink-faint">
									{row.topCategories.join(" · ")}
								</p>
							)}
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
