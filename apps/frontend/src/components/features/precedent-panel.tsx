import { cn } from "cn"
import { useState } from "react"
import { useSimilarVerdicts } from "#/hooks/use-data"
import { truncate } from "#/libs/format"

/**
 * "Kasus serupa" — the precedent panel on a moderation record.
 *
 * ## Why BOTH statuses are offered, and why `kept` is the interesting one
 *
 * A precedent store that only holds deletions can only ever confirm guilt. The
 * question a member actually arrives with is "was this allowed here?", and the
 * answer that can exonerate them is a near-identical message the guild chose to
 * leave up. So the panel defaults to `kept` for a deleted message — the
 * counterfactual — and lets the reader flip to `removed`.
 *
 * ## Three empty states, never collapsed into one
 *
 * `enabled: false` means the bank has not been switched on (no backfill yet).
 * `used: false` means it is on but could not answer. `used: true` with zero
 * results means it answered and nothing similar exists. Rendering all three as
 * "no precedent found" is the one thing this panel must not do: it would tell a
 * member their case is unprecedented when the feature is simply off, which
 * reads as evidence against them.
 */

type TPrecedentStatus = "deleted" | "clean"

export function PrecedentPanel({
	messageId,
	query,
	guildId,
	className,
}: {
	messageId: string
	/** The message body, used verbatim as the semantic query. */
	query: string
	guildId?: string
	className?: string
}) {
	// Default to the exoneration case: "was this kind of message kept before?".
	const [status, setStatus] = useState<TPrecedentStatus>("clean")
	const { data, isLoading } = useSimilarVerdicts(
		messageId,
		query,
		status,
		guildId,
	)

	const results = data?.results ?? []
	const off = data != null && !data.enabled
	const failed = data?.enabled && !data.used

	return (
		<div className={cn("mt-6 border-t border-hairline pt-4", className)}>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="field-label">Kasus serupa</p>
				<div className="flex gap-1">
					{(
						[
							["clean", "Dibiarkan"],
							["deleted", "Dihapus"],
						] as const
					).map(([value, label]) => (
						<button
							key={value}
							type="button"
							onClick={() => setStatus(value)}
							className={cn(
								"rounded-sm px-2 py-0.5 text-micro uppercase tracking-wider transition-colors",
								status === value
									? "bg-ink text-canvas"
									: "text-ink-muted hover:text-ink",
							)}
							aria-pressed={status === value}
						>
							{label}
						</button>
					))}
				</div>
			</div>

			{isLoading ? (
				<p className="mt-3 text-xs text-ink-muted">Mencari preseden…</p>
			) : off ? (
				<p className="mt-3 text-xs text-ink-muted">
					Pencarian preseden belum diaktifkan di deployment ini. Tidak ada
					kesimpulan yang bisa diambil dari panel kosong ini.
				</p>
			) : failed ? (
				<p className="mt-3 text-xs text-ink-muted">
					Pencarian preseden sedang tidak bisa dihubungi. Ini bukan berarti
					tidak ada kasus serupa.
				</p>
			) : results.length === 0 ? (
				<p className="mt-3 text-xs text-ink-muted">
					{status === "clean"
						? "Belum ada pesan serupa yang dibiarkan di server ini."
						: "Belum ada pesan serupa yang dihapus di server ini."}
				</p>
			) : (
				<ul className="mt-3 space-y-3">
					{results.map((row) => (
						<li key={row.messageId ?? row.text} className="text-xs">
							<p className="font-mono text-micro text-ink-faint">
								{row.status === "clean" ? "dibiarkan" : row.status} ·{" "}
								{row.score.toFixed(2)}
							</p>
							<p className="mt-1 leading-relaxed text-ink-muted">
								{truncate(row.text, 240)}
							</p>
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
