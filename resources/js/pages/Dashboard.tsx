// HERO: the fourteen-day signal plot pairs actual message volume with a quiet verdict ring.
import { Head, Link, router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { ArrowRight, Hash, MessageSquare, RefreshCw, ShieldCheck, Trash2, Users } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { AllTimeLabel, EmptyState, ErrorBanner, PageHeading, PanelHeading, StatCard } from '@/components/ui';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';
import { useDebouncedCallback } from '@/lib/use-debounced-callback';
import { dashboardStatusBadge } from '@/lib/verdicts';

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

/**
 * Round an axis maximum up so its quarters are whole numbers.
 *
 * A chart peak of 5 produced tick labels 5, 4, 3, 1, 0 because each quarter was
 * rounded independently. Picking a top that is divisible by 4 keeps the labels
 * evenly spaced, and adding headroom stops the tallest bar from touching the
 * top gridline.
 */
function niceAxisTop(max: number): number {
    if (max <= 4) return 4;
    const step = Math.ceil(max / 4);
    const magnitude = 10 ** Math.max(0, String(step).length - 1);
    const roundedStep = Math.ceil(step / magnitude) * magnitude;
    return roundedStep * 4;
}

export default function Dashboard({ stats, activity, leaderboards }: DashboardProps) {
    const { t, tn } = useI18n();
    const { formatNumber, formatDateTime, formatDay } = useFormatters();
    const [hovered, setHovered] = useState<string | null>(null);
    const [recentDecisions, setRecentDecisions] = useState<RecentDecision[] | null>(null);
    const [decisionsLoading, setDecisionsLoading] = useState(true);
    const [decisionsError, setDecisionsError] = useState('');
    const refreshDecisionsRef = useRef<() => void>(() => {});
    const days = activity;
    const maxActivity = Math.max(1, ...days.map((item) => item.count));
    // The y-axis needs a round top and evenly spaced ticks. Scaling bars to the
    // raw maximum made the four quarter-ticks round to uneven values (a peak of
    // 5 rendered 5,4,3,1,0) and left no headroom, so the tallest bar touched the
    // top gridline. Round the axis up to a "nice" number and divide it into
    // quarters that are guaranteed to be whole numbers.
    const axisTop = niceAxisTop(maxActivity);
    const tickStep = axisTop / 4;
    const yTicks = [4, 3, 2, 1, 0].map((i) => i * tickStep);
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
                if (!response.ok) throw new Error(t('dashboard.recentFailed'));
                const data = (await response.json()) as { items: RecentDecision[] };
                if (!disposed) setRecentDecisions(data.items);
            } catch (cause) {
                if (!disposed) setDecisionsError(cause instanceof Error ? cause.message : t('dashboard.recentFailed'));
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
    }, [t]);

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
        <>
            <Head title={t('dashboard.title')} />
            <div className="page-stack">
                <PageHeading
                    eyebrow={t('dashboard.eyebrow')}
                    title={t('dashboard.heading')}
                    intro={t('dashboard.intro')}
                    actions={
                        <>
                            <AllTimeLabel>{t('dashboard.allTime')}</AllTimeLabel>
                            <Link href="/moderation" className="button button-primary">
                                {t('dashboard.openModeration')} <ArrowRight size={15} />
                            </Link>
                        </>
                    }
                />

                <div className="stats-grid">
                    <StatCard
                        label={t('dashboard.statMessages')}
                        value={formatNumber(stats.totalMessages)}
                        note={t('dashboard.statMessagesNote')}
                        icon={MessageSquare}
                    />
                    <StatCard
                        label={t('dashboard.statMembers')}
                        value={formatNumber(stats.activeUsers)}
                        note={t('dashboard.statMembersNote')}
                        icon={Users}
                    />
                    <StatCard
                        label={t('dashboard.statChannels')}
                        value={formatNumber(stats.activeChannels)}
                        note={t('dashboard.statChannelsNote')}
                        icon={Hash}
                    />
                    <StatCard
                        label={t('dashboard.statFlagged')}
                        value={formatNumber(stats.deletedVerdicts)}
                        note={t('dashboard.statFlaggedNote')}
                        icon={Trash2}
                        tone="danger"
                    />
                </div>

                <div className="overview-charts">
                    <section className="panel activity-panel">
                        <PanelHeading
                            kicker={t('dashboard.activityKicker')}
                            title={t('dashboard.activityTitle')}
                            aside={
                                <span className="chart-legend">
                                    <span /> {t('dashboard.activityLegend')}
                                </span>
                            }
                        />
                        <div className="activity-summary">
                            <strong>{formatNumber(totalActivity)}</strong>
                            <span>{tn('dashboard.activitySummary', totalActivity)}</span>
                            {selected && (
                                <div className="chart-selection">
                                    {formatDay(selected.day)} <b>{formatNumber(selected.count)}</b>
                                </div>
                            )}
                        </div>
                        <div
                            className={`activity-chart ${days.length === 0 ? 'activity-chart-empty' : ''}`}
                            aria-label={t('dashboard.activityAria')}
                        >
                            <div className="chart-y-axis">
                                {yTicks.map((value, index) => (
                                    <span key={value} style={{ top: `${(index / (yTicks.length - 1)) * 100}%` }}>
                                        {formatNumber(value)}
                                    </span>
                                ))}
                            </div>
                            <div className="chart-plot">
                                {days.length === 0 && (
                                    <div className="chart-no-data">{t('dashboard.activityEmpty')}</div>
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
                                                    '--bar-height': `${(item.count / axisTop) * 100}%`,
                                                } as CSSProperties
                                            }
                                            onMouseEnter={() => setHovered(item.day)}
                                            onMouseLeave={() => setHovered(null)}
                                            onFocus={() => setHovered(item.day)}
                                            onBlur={() => setHovered(null)}
                                            aria-label={tn('dashboard.barAria', item.count, {
                                                day: formatDay(item.day),
                                            })}
                                        >
                                            <span className="chart-bar" />
                                            <span className="chart-x-label">
                                                {index === 0 ||
                                                index === days.length - 1 ||
                                                (index % 3 === 0 && index < days.length - 2)
                                                    ? formatDay(item.day)
                                                    : ''}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                        <div className="chart-caption">
                            <span>
                                <span className="status-dot status-good" /> {t('dashboard.activityCaption')}
                            </span>
                            <Link href="/messages">
                                {t('dashboard.exploreArchive')} <ArrowRight size={13} />
                            </Link>
                        </div>
                    </section>

                    <section className="panel verdict-panel">
                        <PanelHeading
                            kicker={t('dashboard.verdictKicker')}
                            title={t('dashboard.verdictTitle')}
                            aside={<ShieldCheck size={19} className="muted-icon" />}
                        />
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
                                        ? t('dashboard.ringClean', { count: formatNumber(totalVerdicts) })
                                        : t('dashboard.ringEmpty')}
                                </span>
                            </div>
                        </div>
                        <div className="verdict-legend">
                            {[
                                { label: t('dashboard.legendClean'), value: stats.cleanVerdicts, tone: 'good' },
                                { label: t('dashboard.legendDeleted'), value: stats.deletedVerdicts, tone: 'danger' },
                                { label: t('dashboard.legendError'), value: stats.errorVerdicts, tone: 'error' },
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
                                {t('dashboard.footnoteSummary', {
                                    clean: formatNumber(stats.cleanVerdicts),
                                    total: formatNumber(totalVerdicts),
                                    percent: cleanPercent,
                                })}
                            </p>
                            <p>{t('dashboard.footnoteBasis')}</p>
                            <p>{t('dashboard.footnoteDeleted')}</p>
                        </div>
                    </section>
                </div>

                <section className="panel overview-analysis-panel">
                    <PanelHeading
                        kicker={t('dashboard.recentKicker')}
                        title={t('dashboard.recentTitle')}
                        aside={
                            <Link href="/moderation" className="text-button">
                                {t('dashboard.allDecisions')} <ArrowRight size={14} />
                            </Link>
                        }
                    />
                    <p className="overview-analysis-intro">{t('dashboard.recentIntro')}</p>
                    {decisionsError && (
                        <ErrorBanner
                            message={`${decisionsError}${recentDecisions ? t('dashboard.recentStale') : ''}`}
                            retryLabel={t('common.retry')}
                            disabled={decisionsLoading}
                            onRetry={() => refreshDecisionsRef.current()}
                        />
                    )}
                    {decisionsLoading && (
                        <p className="overview-analysis-empty" role="status">
                            <RefreshCw size={14} className="animate-spin" /> {t('dashboard.recentLoading')}
                        </p>
                    )}
                    <div className="overview-analysis-list" aria-busy={decisionsLoading}>
                        {recentDecisions?.map((decision) => {
                            const badge = dashboardStatusBadge(t, decision.status);
                            return (
                                <article key={decision.message_id} className="overview-analysis-row">
                                    <div className="overview-analysis-header">
                                        <div>
                                            <strong>{decision.username}</strong>
                                            <time dateTime={new Date(decision.created_at).toISOString()}>
                                                {formatDateTime(decision.created_at)}
                                            </time>
                                        </div>
                                        <span className={`badge badge-${badge.tone}`}>{badge.label}</span>
                                    </div>
                                    <p className="overview-analysis-body">
                                        {decision.content || t('dashboard.noContent')}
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
                            );
                        })}
                    </div>
                    {recentDecisions?.length === 0 && !decisionsLoading && !decisionsError && (
                        <EmptyState
                            icon={ShieldCheck}
                            title={t('dashboard.recentEmptyTitle')}
                            body={t('dashboard.recentEmptyBody')}
                        />
                    )}
                </section>

                <div className="overview-rankings">
                    <section className="panel ranking-panel">
                        <PanelHeading
                            kicker={t('dashboard.channelsKicker')}
                            title={t('dashboard.channelsTitle')}
                            aside={
                                <span className="count-label">
                                    {tn('dashboard.channelsCount', leaderboards.topChannels.length)}
                                </span>
                            }
                        />
                        <div className="ranking-columns">
                            <span>{t('dashboard.channelColumn')}</span>
                            <span>{t('dashboard.messageColumn')}</span>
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
                                        <span
                                            style={{
                                                width: `${(channel.messageCount / maxChannel) * 100}%`,
                                            }}
                                        />
                                    </div>
                                </div>
                                <span className="rank-value">{formatNumber(channel.messageCount)}</span>
                                <ArrowRight size={14} className="rank-arrow" />
                            </Link>
                        ))}
                        {leaderboards.topChannels.length === 0 && (
                            <EmptyState
                                compact
                                icon={Hash}
                                title={t('dashboard.channelsEmptyTitle')}
                                body={t('dashboard.channelsEmptyBody')}
                            />
                        )}
                        <Link href="/messages" className="panel-bottom-link">
                            {t('dashboard.browseMessages')} <ArrowRight size={14} />
                        </Link>
                    </section>
                    <section className="panel ranking-panel">
                        <PanelHeading
                            kicker={t('dashboard.membersKicker')}
                            title={t('dashboard.membersTitle')}
                            aside={
                                <span className="count-label">
                                    {tn('dashboard.membersCount', leaderboards.topUsers.length)}
                                </span>
                            }
                        />
                        <div className="ranking-columns">
                            <span>{t('dashboard.memberColumn')}</span>
                            <span>{t('dashboard.messageColumn')}</span>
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
                            <EmptyState
                                compact
                                icon={Users}
                                title={t('dashboard.membersEmptyTitle')}
                                body={t('dashboard.membersEmptyBody')}
                            />
                        )}
                        <div className="panel-bottom-note">{t('dashboard.rankingNote')}</div>
                    </section>
                </div>
                <div className="overview-note">
                    <ShieldCheck size={15} />
                    <span>{t('dashboard.note')}</span>
                    <Link href="/moderation">
                        {t('dashboard.viewDecisions')} <ArrowRight size={13} />
                    </Link>
                </div>
            </div>
        </>
    );
}
