// HERO: the fourteen-day signal plot pairs actual message volume with a quiet verdict ring.
import { Head, Link, router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { ArrowRight, CalendarDays, Hash, MessageSquare, RefreshCw, ShieldCheck, Trash2, Users } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { Shell } from '@/layouts/Shell';
import { useDebouncedCallback } from '@/lib/use-debounced-callback';
import { formatDateTime, formatNumber } from '@/lib/format';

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

interface RecentDecision {
    message_id: string;
    status: string;
    reason: string | null;
    analysis?: string | null;
    ai_status?: string | null;
    confidence: number | null;
    action: string | null;
    categories: string[];
    created_at: number;
    username: string;
    content: string;
}

const dayFormatter = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });

function dayLabel(day: string) {
    return dayFormatter.format(new Date(`${day}T12:00:00+07:00`));
}

export default function Dashboard({ stats, activity, leaderboards }: DashboardProps) {
    const [hovered, setHovered] = useState<string | null>(null);
    const [recentDecisions, setRecentDecisions] = useState<RecentDecision[] | null>(null);
    const [decisionsLoading, setDecisionsLoading] = useState(true);
    const [decisionsError, setDecisionsError] = useState('');
    const refreshDecisionsRef = useRef<() => void>(() => {});
    const days = activity;
    const maxActivity = Math.max(1, ...days.map((item) => item.count));
    const totalActivity = days.reduce((sum, item) => sum + item.count, 0);
    const totalVerdicts = stats.cleanVerdicts + stats.deletedVerdicts + stats.errorVerdicts;
    const cleanPercent = totalVerdicts ? Math.round((stats.cleanVerdicts / totalVerdicts) * 100) : 0;
    const cleanAngle = totalVerdicts ? (stats.cleanVerdicts / totalVerdicts) * 360 : 0;
    const deletedAngle = totalVerdicts ? ((stats.cleanVerdicts + stats.deletedVerdicts) / totalVerdicts) * 360 : 0;
    const maxChannel = Math.max(1, ...leaderboards.topChannels.map((channel) => channel.messageCount));
    const maxUser = Math.max(1, ...leaderboards.topUsers.map((user) => user.messageCount));
    const selected = days.find((item) => item.day === hovered);

    useEffect(() => {
        let disposed = false;
        let inFlight = false;
        let refreshQueued = false;
        let controller: AbortController | null = null;

        function requestRefresh() {
            if (disposed) return;
            if (inFlight) {
                refreshQueued = true;
                return;
            }
            void loadDecisions();
        }

        async function loadDecisions() {
            inFlight = true;
            controller = new AbortController();
            setDecisionsLoading(true);
            setDecisionsError('');
            try {
                const response = await fetch('/api/v1/moderation/verdicts?limit=5', { signal: controller.signal });
                if (!response.ok) throw new Error('Keputusan terbaru belum dapat dimuat. Coba lagi.');
                const data = (await response.json()) as { items: RecentDecision[] };
                if (!disposed) setRecentDecisions(data.items);
            } catch (cause) {
                if (!disposed)
                    setDecisionsError(cause instanceof Error ? cause.message : 'Keputusan terbaru belum dapat dimuat.');
            } finally {
                inFlight = false;
                if (!disposed) {
                    setDecisionsLoading(false);
                    if (refreshQueued) {
                        refreshQueued = false;
                        requestRefresh();
                    }
                }
            }
        }

        refreshDecisionsRef.current = requestRefresh;
        requestRefresh();
        return () => {
            disposed = true;
            controller?.abort();
            refreshDecisionsRef.current = () => {};
        };
    }, []);

    // One coalesced reload for a burst of realtime events; `refreshDecisions`
    // additionally refetches the recent-decision strip.
    const reloadDashboard = useDebouncedCallback(() => router.reload({ only: ['stats', 'activity', 'leaderboards'] }));
    const reloadDashboardAndDecisions = useDebouncedCallback(() => {
        router.reload({ only: ['stats', 'activity', 'leaderboards'] });
        refreshDecisionsRef.current();
    });

    useEchoPublic('gmw', 'message_analyzed', reloadDashboardAndDecisions);
    useEchoPublic('gmw', 'message_created', reloadDashboard);
    useEchoPublic('gmw', 'message_deleted', reloadDashboard);
    useEchoPublic('gmw', 'moderation_action', reloadDashboardAndDecisions);

    return (
        <Shell>
            <Head title="Overview · Nous" />
            <div className="page-stack">
                <div className="page-heading">
                    <div>
                        <div className="eyebrow">
                            <span className="eyebrow-line" /> THE BIG PICTURE
                        </div>
                        <h1>
                            Community, in focus<span className="heading-period">.</span>
                        </h1>
                        <p>Ringkasan arsip dan keputusan moderasi, dengan alasan di balik setiap hasil.</p>
                    </div>
                    <div className="heading-actions">
                        <span className="date-label">
                            <CalendarDays size={15} /> Ringkasan seluruh waktu
                        </span>
                        <Link href="/moderation" className="button button-primary">
                            Open moderation <ArrowRight size={15} />
                        </Link>
                    </div>
                </div>

                <div className="stats-grid">
                    {[
                        {
                            label: 'Messages in archive',
                            value: stats.totalMessages,
                            icon: MessageSquare,
                            note: 'Seluruh waktu · pesan belum dihapus',
                            className: '',
                        },
                        {
                            label: 'Active members',
                            value: stats.activeUsers,
                            icon: Users,
                            note: 'Seluruh waktu · member dalam arsip',
                            className: '',
                        },
                        {
                            label: 'Active channels',
                            value: stats.activeChannels,
                            icon: Hash,
                            note: 'Seluruh waktu · channel dalam arsip',
                            className: '',
                        },
                        {
                            label: 'Verdicts requiring action',
                            value: stats.deletedVerdicts,
                            icon: Trash2,
                            note: 'Status deleted · bukan jumlah eksekusi bot',
                            className: 'stat-tone-danger',
                        },
                    ].map((stat) => (
                        <section key={stat.label} className={`stat-card ${stat.className}`}>
                            <div className="stat-topline">
                                <span className="stat-label">{stat.label}</span>
                                <span className="stat-icon">
                                    <stat.icon size={17} />
                                </span>
                            </div>
                            <div className="stat-value">{formatNumber(stat.value)}</div>
                            <div className="stat-note">{stat.note}</div>
                        </section>
                    ))}
                </div>

                <div className="overview-charts">
                    <section className="panel activity-panel">
                        <div className="panel-heading">
                            <div>
                                <div className="panel-kicker">COMMUNITY PULSE</div>
                                <h2 className="panel-title">Message activity</h2>
                            </div>
                            <span className="chart-legend">
                                <span /> Messages
                            </span>
                        </div>
                        <div className="activity-summary">
                            <strong>{formatNumber(totalActivity)}</strong>
                            <span>pesan belum dihapus · 14 hari terakhir</span>
                            {selected && (
                                <div className="chart-selection">
                                    {dayLabel(selected.day)} <b>{formatNumber(selected.count)}</b>
                                </div>
                            )}
                        </div>
                        <div
                            className={`activity-chart ${days.length === 0 ? 'activity-chart-empty' : ''}`}
                            aria-label="Daily non-deleted message counts for the last 14 days"
                        >
                            <div className="chart-y-axis">
                                {[1, 0.75, 0.5, 0.25, 0].map((fraction) => (
                                    <span key={fraction}>{formatNumber(Math.round(maxActivity * fraction))}</span>
                                ))}
                            </div>
                            <div className="chart-plot">
                                {days.length === 0 && (
                                    <div className="chart-no-data">No activity recorded in this period.</div>
                                )}
                                <div className="chart-grid" aria-hidden>
                                    {[0, 1, 2, 3, 4].map((line) => (
                                        <span key={line} />
                                    ))}
                                </div>
                                <div className="chart-bars">
                                    {days.map((item, index) => (
                                        <button
                                            type="button"
                                            key={item.day}
                                            className={`chart-bar-column ${index === days.length - 1 ? 'chart-bar-current' : ''} ${hovered === item.day ? 'chart-bar-selected' : ''}`}
                                            style={
                                                {
                                                    '--bar-height': `${(item.count / maxActivity) * 100}%`,
                                                } as CSSProperties
                                            }
                                            onMouseEnter={() => setHovered(item.day)}
                                            onMouseLeave={() => setHovered(null)}
                                            onFocus={() => setHovered(item.day)}
                                            onBlur={() => setHovered(null)}
                                            aria-label={`${dayLabel(item.day)}: ${formatNumber(item.count)} messages`}
                                        >
                                            <span className="chart-bar" />
                                            <span className="chart-x-label">
                                                {index === 0 ||
                                                index === days.length - 1 ||
                                                (index % 3 === 0 && index < days.length - 2)
                                                    ? dayLabel(item.day)
                                                    : ''}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                        <div className="chart-caption">
                            <span>
                                <span className="status-dot status-good" /> Jumlah harian · 14 hari terakhir, terpisah
                                dari total arsip
                            </span>
                            <Link href="/messages">
                                Explore archive <ArrowRight size={13} />
                            </Link>
                        </div>
                    </section>

                    <section className="panel verdict-panel">
                        <div className="panel-heading">
                            <div>
                                <div className="panel-kicker">AUTOMATED REVIEW</div>
                                <h2 className="panel-title">Verdict breakdown</h2>
                            </div>
                            <ShieldCheck size={19} className="muted-icon" />
                        </div>
                        <div
                            className={`verdict-ring ${totalVerdicts === 0 ? 'verdict-ring-empty' : ''}`}
                            style={
                                {
                                    '--clean-angle': `${cleanAngle}deg`,
                                    '--deleted-angle': `${deletedAngle}deg`,
                                } as CSSProperties
                            }
                        >
                            <div className="verdict-ring-center">
                                <strong>{totalVerdicts ? formatNumber(stats.cleanVerdicts) : '—'}</strong>
                                <span>
                                    {totalVerdicts
                                        ? `clean dari ${formatNumber(totalVerdicts)} hasil`
                                        : 'belum ada keputusan'}
                                </span>
                            </div>
                        </div>
                        <div className="verdict-legend">
                            {[
                                { label: 'Clean · tidak melanggar', value: stats.cleanVerdicts, tone: 'good' },
                                { label: 'Deleted · perlu tindakan', value: stats.deletedVerdicts, tone: 'danger' },
                                { label: 'Error · analisis gagal', value: stats.errorVerdicts, tone: 'error' },
                            ].map((item) => (
                                <div key={item.label}>
                                    <span>
                                        <i className={`status-dot status-${item.tone}`} />
                                        {item.label}
                                    </span>
                                    <strong>{formatNumber(item.value)}</strong>
                                    <small>
                                        {totalVerdicts ? `${((item.value / totalVerdicts) * 100).toFixed(1)}%` : '—'}
                                    </small>
                                </div>
                            ))}
                        </div>
                        <div className="panel-footnote overview-analysis-explanation">
                            <p>
                                {formatNumber(stats.cleanVerdicts)} hasil clean dari {formatNumber(totalVerdicts)} hasil
                                tercatat ({cleanPercent}%) · seluruh waktu.
                            </p>
                            <p>
                                Persentase memakai total clean + deleted + error, bukan jumlah pesan atau tingkat
                                keamanan komunitas. Error belum menghasilkan keputusan valid.
                            </p>
                            <p>
                                Status deleted menandakan perlu tindakan; rekomendasinya dapat berupa hapus pesan atau
                                reset nickname. Eksekusi bot dicatat terpisah.
                            </p>
                        </div>
                    </section>
                </div>

                <section className="panel overview-analysis-panel">
                    <div className="panel-heading">
                        <div>
                            <div className="panel-kicker">ALASAN DI BALIK KEPUTUSAN</div>
                            <h2 className="panel-title">Analisis terbaru</h2>
                        </div>
                        <Link href="/moderation" className="text-button">
                            Semua keputusan <ArrowRight size={14} />
                        </Link>
                    </div>
                    <p className="overview-analysis-intro">
                        Lima hasil terakhir beserta isi pesan, alasan, kategori, dan rekomendasi AI. Buka detail untuk
                        melihat bukti dan tindakan bot yang tercatat.
                    </p>
                    {decisionsError && (
                        <div className="overview-analysis-empty" role="alert">
                            <p>
                                {decisionsError}
                                {recentDecisions
                                    ? ' Daftar di bawah menampilkan hasil terakhir yang berhasil dimuat.'
                                    : ''}
                            </p>
                            <button
                                type="button"
                                className="text-button"
                                disabled={decisionsLoading}
                                onClick={() => refreshDecisionsRef.current()}
                            >
                                Coba lagi
                            </button>
                        </div>
                    )}
                    {decisionsLoading && (
                        <p className="overview-analysis-empty" role="status">
                            <RefreshCw size={14} className="animate-spin" /> Memuat keputusan terbaru…
                        </p>
                    )}
                    <div className="overview-analysis-list" aria-busy={decisionsLoading}>
                        {recentDecisions?.map((decision) => (
                            <article key={decision.message_id} className="overview-analysis-row">
                                <div className="overview-analysis-header">
                                    <div>
                                        <strong>{decision.username}</strong>
                                        <time dateTime={new Date(decision.created_at).toISOString()}>
                                            {formatDateTime(decision.created_at)}
                                        </time>
                                    </div>
                                    <span
                                        className={`badge ${decision.status === 'clean' ? 'badge-good' : decision.status === 'deleted' ? 'badge-danger' : decision.status === 'error' ? 'badge-error' : 'badge-neutral'}`}
                                    >
                                        {decision.status === 'clean'
                                            ? 'Tidak melanggar'
                                            : decision.status === 'deleted'
                                              ? 'Perlu tindakan'
                                              : decision.status === 'error'
                                                ? 'Analisis gagal'
                                                : decision.status}
                                    </span>
                                </div>
                                <p className="overview-analysis-body">
                                    {decision.content || 'Isi pesan tidak tersedia pada catatan ini.'}
                                </p>
                                <AnalysisSummary
                                    messageId={decision.message_id}
                                    status={decision.status}
                                    reason={decision.reason}
                                    analysis={decision.analysis}
                                    confidence={decision.confidence}
                                    categories={decision.categories}
                                    action={decision.action}
                                    aiStatus={decision.ai_status}
                                />
                            </article>
                        ))}
                    </div>
                    {recentDecisions?.length === 0 && !decisionsLoading && !decisionsError && (
                        <div className="overview-analysis-empty">
                            <ShieldCheck size={24} />
                            <strong>Belum ada hasil analisis tercatat</strong>
                            <p>
                                Alasan dan bukti akan muncul setelah AI memproses pesan. Data kosong bukan kesimpulan
                                bahwa semua pesan aman.
                            </p>
                        </div>
                    )}
                </section>

                <div className="overview-rankings">
                    <section className="panel ranking-panel">
                        <div className="panel-heading">
                            <div>
                                <div className="panel-kicker">WHERE CONVERSATIONS HAPPEN</div>
                                <h2 className="panel-title">Active channels</h2>
                            </div>
                            <span className="count-label">{leaderboards.topChannels.length} channels · all time</span>
                        </div>
                        <div className="ranking-columns">
                            <span>CHANNEL</span>
                            <span>MESSAGES</span>
                        </div>
                        {leaderboards.topChannels.map((channel, index) => (
                            <Link
                                href={`/messages?channelId=${encodeURIComponent(channel.channelId)}`}
                                className="ranking-row"
                                key={channel.channelId}
                            >
                                <span className="rank-index">{String(index + 1).padStart(2, '0')}</span>
                                <span className="channel-glyph">
                                    <Hash size={16} />
                                </span>
                                <div className="rank-main">
                                    <strong>{channel.name}</strong>
                                    <div className="rank-meter">
                                        <span style={{ width: `${(channel.messageCount / maxChannel) * 100}%` }} />
                                    </div>
                                </div>
                                <span className="rank-value">{formatNumber(channel.messageCount)}</span>
                                <ArrowRight size={14} className="rank-arrow" />
                            </Link>
                        ))}
                        {leaderboards.topChannels.length === 0 && (
                            <div className="empty-state empty-state-compact">
                                <Hash size={24} />
                                <strong>Room for conversation</strong>
                                <p>Active channels will appear as messages arrive.</p>
                            </div>
                        )}
                        <Link href="/messages" className="panel-bottom-link">
                            Browse messages <ArrowRight size={14} />
                        </Link>
                    </section>
                    <section className="panel ranking-panel">
                        <div className="panel-heading">
                            <div>
                                <div className="panel-kicker">THE PEOPLE BEHIND THE SIGNAL</div>
                                <h2 className="panel-title">Active members</h2>
                            </div>
                            <span className="count-label">{leaderboards.topUsers.length} members · all time</span>
                        </div>
                        <div className="ranking-columns">
                            <span>MEMBER</span>
                            <span>MESSAGES</span>
                        </div>
                        {leaderboards.topUsers.map((user, index) => (
                            <div className="ranking-row" key={user.userId}>
                                <span className="rank-index">{String(index + 1).padStart(2, '0')}</span>
                                <span className={`record-avatar avatar-tone-${index % 5}`}>
                                    {user.username.slice(0, 2).toUpperCase()}
                                </span>
                                <div className="rank-main">
                                    <strong>{user.username}</strong>
                                    <div className="rank-meter">
                                        <span style={{ width: `${(user.messageCount / maxUser) * 100}%` }} />
                                    </div>
                                </div>
                                <span className="rank-value">{formatNumber(user.messageCount)}</span>
                            </div>
                        ))}
                        {leaderboards.topUsers.length === 0 && (
                            <div className="empty-state empty-state-compact">
                                <Users size={24} />
                                <strong>Your community starts here</strong>
                                <p>Member activity will appear as messages arrive.</p>
                            </div>
                        )}
                        <div className="panel-bottom-note">
                            Peringkat seluruh waktu · pesan dalam arsip yang belum dihapus
                        </div>
                    </section>
                </div>
                <div className="overview-note">
                    <ShieldCheck size={15} />
                    <span>Context first. Every moderation decision keeps its reason and evidence.</span>
                    <Link href="/moderation">
                        View verdicts <ArrowRight size={13} />
                    </Link>
                </div>
            </div>
        </Shell>
    );
}
