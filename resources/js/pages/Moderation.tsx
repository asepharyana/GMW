import { router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { useState } from 'react';
import { Shell } from '@/layouts/Shell';
import { formatDateTime, formatNumber } from '@/lib/format';

interface VerdictItem {
    message_id: string;
    status: string;
    reason: string | null;
    confidence: number;
    action: string | null;
    categories: string[];
    created_at: number;
    username: string;
    content: string;
}

interface ActionItem {
    id: string;
    message_id: string | null;
    action_type: string;
    reason: string | null;
    status: string;
    created_at: number;
}

interface ModerationProps {
    stats: { total: number; deleted: number; clean: number; error: number };
    queue: { pending: number; claimed: number; retryWait: number; dead: number; analyzed: number };
    coverage: { total: number; completed: number; coverageRate: number };
    verdicts: { items: VerdictItem[]; nextCursor: string | null };
    actions: { items: ActionItem[] };
}

export default function Moderation({ stats, queue, coverage, verdicts, actions }: ModerationProps) {
    const [statusFilter, setStatusFilter] = useState('');
    const [verdictItems, setVerdictItems] = useState<VerdictItem[]>(verdicts.items);
    const [nextCursor, setNextCursor] = useState<string | null>(verdicts.nextCursor);

    useEchoPublic('gmw', 'moderation_action', () => {
        router.reload({ only: ['stats', 'actions', 'verdicts'] });
    });
    useEchoPublic('gmw', 'message_analyzed', () => {
        router.reload({ only: ['stats', 'queue', 'coverage', 'verdicts'] });
    });

    async function loadVerdicts(status: string, cursor?: string) {
        const params = new URLSearchParams();
        if (status) params.set('status', status);
        if (cursor) params.set('cursor', cursor);
        const res = await fetch(`/api/v1/moderation/verdicts?${params.toString()}`);
        if (res.ok) {
            const data = (await res.json()) as ModerationProps['verdicts'];
            setVerdictItems((prev) => (cursor ? [...prev, ...data.items] : data.items));
            setNextCursor(data.nextCursor);
        }
    }

    return (
        <Shell>
            <div className="space-y-10">
                <section className="border-t-2 border-(--rule-strong) pt-4">
                    <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                        Antrean & Coverage (7 Hari)
                    </div>
                    <div className="mt-4 grid grid-cols-2 gap-6 sm:grid-cols-5">
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Pending</div>
                            <div className="mt-1 font-mono text-2xl font-semibold">{formatNumber(queue.pending)}</div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Claimed</div>
                            <div className="mt-1 font-mono text-2xl font-semibold">{formatNumber(queue.claimed)}</div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Retry Wait</div>
                            <div className="mt-1 font-mono text-2xl font-semibold">{formatNumber(queue.retryWait)}</div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Dead</div>
                            <div className="mt-1 font-mono text-2xl font-semibold">{formatNumber(queue.dead)}</div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Coverage</div>
                            <div className="mt-1 font-mono text-2xl font-semibold">{coverage.coverageRate}%</div>
                        </div>
                    </div>
                </section>

                <section className="border-t-2 border-(--rule-strong) pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                            Verdict Slip ({formatNumber(stats.total)})
                        </div>
                        <div className="flex gap-1 font-mono text-xs">
                            {['', 'deleted', 'clean', 'error'].map((st) => (
                                <button
                                    key={st || 'all'}
                                    type="button"
                                    onClick={() => {
                                        setStatusFilter(st);
                                        void loadVerdicts(st);
                                    }}
                                    className={`rounded-[2px] px-2.5 py-1 ${
                                        statusFilter === st
                                            ? 'bg-(--lime) text-(--lime-ink)'
                                            : 'border border-(--panel-border) text-(--text-secondary)'
                                    }`}
                                >
                                    {st || 'all'}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="mt-4 divide-y divide-(--panel-border)">
                        {verdictItems.map((v) => (
                            <article key={v.message_id} className="py-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <span className="font-semibold">{v.username}</span>
                                        <span className="font-mono text-xs text-(--text-muted)">
                                            {formatDateTime(v.created_at)}
                                        </span>
                                    </div>
                                    <span className="font-mono text-xs uppercase">
                                        {v.status} · {(v.confidence * 100).toFixed(0)}%
                                    </span>
                                </div>
                                <p className="mt-1.5 text-sm text-(--text-secondary)">{v.content}</p>
                                {v.reason && (
                                    <p className="mt-1.5 text-xs text-(--color-danger)">Alasan: {v.reason}</p>
                                )}
                            </article>
                        ))}
                        {verdictItems.length === 0 && (
                            <p className="py-4 text-sm text-(--text-muted)">Belum ada verdict.</p>
                        )}
                    </div>

                    {nextCursor && (
                        <button
                            type="button"
                            onClick={() => void loadVerdicts(statusFilter, nextCursor)}
                            className="mt-3 w-full rounded-[2px] border border-(--panel-border) py-2 font-mono text-xs"
                        >
                            Muat lebih banyak
                        </button>
                    )}
                </section>

                <section className="border-t-2 border-(--rule-strong) pt-4">
                    <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                        Riwayat Eksekusi Bot
                    </div>
                    <div className="mt-3 divide-y divide-(--panel-border)">
                        {actions.items.map((a) => (
                            <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                                <div>
                                    <span className="font-mono font-semibold">{a.action_type}</span>
                                    <span className="ml-2 text-(--text-secondary)">{a.reason ?? '—'}</span>
                                </div>
                                <div className="font-mono text-(--text-muted)">
                                    {a.status} · {formatDateTime(a.created_at)}
                                </div>
                            </div>
                        ))}
                        {actions.items.length === 0 && (
                            <p className="py-4 text-sm text-(--text-muted)">Belum ada aksi eksekusi.</p>
                        )}
                    </div>
                </section>
            </div>
        </Shell>
    );
}
