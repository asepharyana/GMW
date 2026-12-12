import { router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { Shell } from '@/layouts/Shell';
import { formatNumber } from '@/lib/format';

interface DashboardProps {
    stats: {
        totalMessages: number;
        activeUsers: number;
        activeChannels: number;
        deletedVerdicts: number;
        cleanVerdicts: number;
        errorVerdicts: number;
    };
    activity: Array<{ day: string; count: number }>;
    leaderboards: {
        topUsers: Array<{ userId: string; username: string; messageCount: number }>;
        topChannels: Array<{ channelId: string; name: string; messageCount: number }>;
    };
}

export default function Dashboard({ stats, activity, leaderboards }: DashboardProps) {
    useEchoPublic('gmw', 'message_analyzed', () => {
        router.reload({ only: ['stats', 'activity', 'leaderboards'] });
    });
    useEchoPublic('gmw', 'moderation_action', () => {
        router.reload({ only: ['stats'] });
    });

    const maxActivity = Math.max(1, ...activity.map((a) => a.count));

    return (
        <Shell>
            <div className="space-y-10">
                <section className="border-t-2 border-(--rule-strong) pt-4">
                    <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                        Ringkasan Guild
                    </div>
                    <div className="mt-4 grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-6">
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Total Pesan</div>
                            <div className="mt-1 font-mono text-3xl font-semibold tracking-tight">
                                {formatNumber(stats.totalMessages)}
                            </div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">User Aktif</div>
                            <div className="mt-1 font-mono text-3xl font-semibold tracking-tight">
                                {formatNumber(stats.activeUsers)}
                            </div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Channel</div>
                            <div className="mt-1 font-mono text-3xl font-semibold tracking-tight">
                                {formatNumber(stats.activeChannels)}
                            </div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--color-danger)">Dihapus AI</div>
                            <div className="mt-1 font-mono text-3xl font-semibold tracking-tight text-(--color-danger)">
                                {formatNumber(stats.deletedVerdicts)}
                            </div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Bersih</div>
                            <div className="mt-1 font-mono text-3xl font-semibold tracking-tight">
                                {formatNumber(stats.cleanVerdicts)}
                            </div>
                        </div>
                        <div>
                            <div className="font-mono text-xs text-(--text-muted)">Error</div>
                            <div className="mt-1 font-mono text-3xl font-semibold tracking-tight">
                                {formatNumber(stats.errorVerdicts)}
                            </div>
                        </div>
                    </div>
                </section>

                <section className="border-t-2 border-(--rule-strong) pt-4">
                    <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                        Aktivitas 14 Hari Terakhir
                    </div>
                    {activity.length === 0 ? (
                        <p className="mt-4 text-sm text-(--text-muted)">Belum ada data aktivitas.</p>
                    ) : (
                        <div className="mt-4 flex h-36 items-end gap-1.5 border-b border-(--panel-border) pb-2">
                            {activity.map((item) => {
                                const pct = Math.max(4, Math.round((item.count / maxActivity) * 100));
                                return (
                                    <div key={item.day} className="group flex flex-1 flex-col items-center gap-1">
                                        <div
                                            className="w-full rounded-t-[2px] bg-(--accent-signal) transition-all group-hover:bg-(--lime)"
                                            style={{ height: `${pct}%` }}
                                            title={`${item.day}: ${formatNumber(item.count)} pesan`}
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                <div className="grid gap-8 md:grid-cols-2">
                    <section className="border-t-2 border-(--rule-strong) pt-4">
                        <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                            Member Teraktif
                        </div>
                        <div className="mt-3 divide-y divide-(--panel-border)">
                            {leaderboards.topUsers.map((u) => (
                                <div key={u.userId} className="flex items-center justify-between py-2 text-sm">
                                    <span className="truncate font-medium">{u.username}</span>
                                    <span className="font-mono text-xs text-(--text-muted)">
                                        {formatNumber(u.messageCount)}
                                    </span>
                                </div>
                            ))}
                            {leaderboards.topUsers.length === 0 && (
                                <p className="py-3 text-sm text-(--text-muted)">Belum ada data.</p>
                            )}
                        </div>
                    </section>

                    <section className="border-t-2 border-(--rule-strong) pt-4">
                        <div className="font-mono text-xs uppercase tracking-wider text-(--text-muted)">
                            Channel Teraktif
                        </div>
                        <div className="mt-3 divide-y divide-(--panel-border)">
                            {leaderboards.topChannels.map((c) => (
                                <div key={c.channelId} className="flex items-center justify-between py-2 text-sm">
                                    <span className="truncate font-medium">#{c.name}</span>
                                    <span className="font-mono text-xs text-(--text-muted)">
                                        {formatNumber(c.messageCount)}
                                    </span>
                                </div>
                            ))}
                            {leaderboards.topChannels.length === 0 && (
                                <p className="py-3 text-sm text-(--text-muted)">Belum ada data.</p>
                            )}
                        </div>
                    </section>
                </div>
            </div>
        </Shell>
    );
}
