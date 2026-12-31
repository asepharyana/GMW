import { Head, Link } from '@inertiajs/react';
import { ArrowRight, Hash, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import {
    AllTimeLabel,
    Badge,
    ButtonLink,
    EmptyState,
    ErrorBanner,
    PageHeader,
    Readout,
    RecordAvatar,
    RefreshBanner,
    SectionHeading,
} from '@/components/ui';
import { fetchJson } from '@/lib/api';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';
import { contentText, readableText } from '@/lib/readable';
import { useMessageEvents } from '@/lib/realtime-events';
import { useCoalescedLoader } from '@/lib/use-coalesced-loader';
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

export default function Dashboard({
    stats: initialStats,
    activity: initialActivity,
    leaderboards: initialLeaderboards,
}: DashboardProps) {
    const { t, tn } = useI18n();
    const { formatNumber, formatDateTime, formatDay } = useFormatters();
    const [stats, setStats] = useState(initialStats);
    const [activity, setActivity] = useState(initialActivity);
    const [leaderboards, setLeaderboards] = useState(initialLeaderboards);
    const [overviewError, setOverviewError] = useState('');
    const [decisionRevisions, setDecisionRevisions] = useState<Record<string, number>>({});
    const [hoveredDay, setHoveredDay] = useState<string | null>(null);
    const [focusedDay, setFocusedDay] = useState<string | null>(null);
    const [pinnedDay, setPinnedDay] = useState<string | null>(null);
    const [recentDecisions, setRecentDecisions] = useState<RecentDecision[] | null>(null);
    const [decisionsLoading, setDecisionsLoading] = useState(true);
    const [decisionsRefreshing, setDecisionsRefreshing] = useState(false);
    const [decisionsError, setDecisionsError] = useState('');
    const hasDecisions = useRef(false);
    const refreshDecisionsRef = useRef<() => void>(() => {});

    const days = activity;
    const maxActivity = Math.max(1, ...days.map((item) => item.count));
    const axisTop = niceAxisTop(maxActivity);
    const tickStep = axisTop / 4;
    const yTicks = [4, 3, 2, 1, 0].map((i) => i * tickStep);
    const totalActivity = days.reduce((sum, item) => sum + item.count, 0);
    const totalVerdicts = stats.cleanVerdicts + stats.deletedVerdicts + stats.errorVerdicts;
    const cleanPercent = totalVerdicts ? Math.round((stats.cleanVerdicts / totalVerdicts) * 100) : 0;
    const sharePercent = (count: number) =>
        totalVerdicts ? formatNumber(Number(((count / totalVerdicts) * 100).toFixed(1))) : '—';
    const maxChannel = Math.max(1, ...leaderboards.topChannels.map((channel) => channel.messageCount));
    const maxUser = Math.max(1, ...leaderboards.topUsers.map((user) => user.messageCount));
    const activeDay = pinnedDay ?? focusedDay ?? hoveredDay;
    const selected = days.find((item) => item.day === activeDay);

    const spectrumAria = totalVerdicts
        ? `${t('dashboard.legendClean')} ${sharePercent(stats.cleanVerdicts)}% · ${t('dashboard.legendDeleted')} ${sharePercent(stats.deletedVerdicts)}% · ${t('dashboard.legendError')} ${sharePercent(stats.errorVerdicts)}%`
        : t('dashboard.ringEmpty');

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
            if (!hasDecisions.current) setDecisionsLoading(true);
            else setDecisionsRefreshing(true);
            setDecisionsError('');
            try {
                const response = await fetch('/api/v1/moderation/verdicts?limit=5', { signal: controller.signal });
                if (!response.ok) throw new Error(t('dashboard.recentFailed'));
                const data = (await response.json()) as { items: RecentDecision[] };
                if (!disposed) {
                    hasDecisions.current = true;
                    setRecentDecisions(data.items);
                }
            } catch (cause) {
                if (!disposed) setDecisionsError(cause instanceof Error ? cause.message : t('dashboard.recentFailed'));
            } finally {
                inFlight = false;
                if (!disposed) {
                    setDecisionsLoading(false);
                    setDecisionsRefreshing(false);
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

    // Targeted JSON refreshes instead of an Inertia partial reload, so the page
    // bands and their readouts stay in place while the record updates.
    const overviewLoader = useCoalescedLoader(async (signal) => {
        try {
            const [nextStats, nextActivity, nextLeaderboards] = await Promise.all([
                fetchJson<DashboardProps['stats']>('/api/v1/dashboard/stats', signal),
                fetchJson<DashboardProps['activity']>('/api/v1/dashboard/activity?days=14', signal),
                fetchJson<DashboardProps['leaderboards']>('/api/v1/dashboard/leaderboards?limit=10', signal),
            ]);
            if (signal.aborted) return;
            setStats(nextStats);
            setActivity(nextActivity);
            setLeaderboards(nextLeaderboards);
            setOverviewError('');
        } catch {
            if (!signal.aborted) setOverviewError(t('common.realtimeFailed'));
        }
    }, 250);

    const bumpDecisionRevision = (id: string | null) => {
        if (!id) return;
        setDecisionRevisions((previous) => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }));
    };

    useMessageEvents({
        onCreated: () => overviewLoader.schedule(),
        onUpdated: () => overviewLoader.schedule(),
        onDeleted: () => overviewLoader.schedule(),
        onAnalyzed: (event) => {
            overviewLoader.schedule();
            bumpDecisionRevision(event.message_id);
            refreshDecisionsRef.current();
        },
        onAction: (event) => {
            overviewLoader.schedule();
            bumpDecisionRevision(event.message_id);
            refreshDecisionsRef.current();
        },
    });

    return (
        <>
            <Head title={t('dashboard.title')} />
            <div className="page-stack dashboard-page">
                <PageHeader
                    title={t('dashboard.heading')}
                    intro={t('dashboard.intro')}
                    actions={
                        <ButtonLink href="/moderation" variant="primary" rightIcon={ArrowRight}>
                            {t('dashboard.openModeration')}
                        </ButtonLink>
                    }
                />
                {overviewError && (
                    <ErrorBanner
                        message={overviewError}
                        retryLabel={t('common.retry')}
                        disabled={false}
                        onRetry={() => {
                            setOverviewError('');
                            overviewLoader.runNow();
                        }}
                    />
                )}

                <section className="hero-band" aria-label={t('dashboard.allTime')}>
                    <AllTimeLabel>{t('dashboard.allTime')}</AllTimeLabel>
                    <Readout
                        variant="poster"
                        label={t('dashboard.statMessages')}
                        value={formatNumber(stats.totalMessages)}
                        note={t('dashboard.statMessagesNote')}
                    />
                    <Readout
                        variant="outline"
                        label={t('dashboard.windowLabel')}
                        value={formatNumber(totalActivity)}
                        note={t('dashboard.windowNote')}
                    />
                    <div className="hero-index">
                        <Readout
                            variant="plain"
                            label={t('dashboard.statMembers')}
                            value={formatNumber(stats.activeUsers)}
                            note={t('dashboard.statMembersNote')}
                        />
                        <Readout
                            variant="plain"
                            label={t('dashboard.statChannels')}
                            value={formatNumber(stats.activeChannels)}
                            note={t('dashboard.statChannelsNote')}
                        />
                    </div>
                </section>

                <div className="split-band">
                    <section className="rule-band activity-section" aria-labelledby="dashboard-activity-title">
                        <SectionHeading
                            index="01"
                            kicker={t('dashboard.activityKicker')}
                            title={t('dashboard.activityTitle')}
                            id="dashboard-activity-title"
                            aside={
                                selected ? (
                                    <span className="activity-legend" aria-live={pinnedDay ? 'polite' : undefined}>
                                        <span className="status-dot status-good" aria-hidden />
                                        {t('dashboard.activitySelection', {
                                            day: formatDay(selected.day),
                                            count: formatNumber(selected.count),
                                        })}
                                    </span>
                                ) : (
                                    <span className="activity-legend">
                                        <span className="status-dot status-good" aria-hidden />
                                        {t('dashboard.activityLegend')}
                                    </span>
                                )
                            }
                        />
                        <div
                            className={`activity-chart ${days.length === 0 ? 'activity-chart-empty' : ''}`}
                            role="group"
                            aria-label={t('dashboard.activityAria')}
                        >
                            <div className="chart-y-axis" aria-hidden>
                                {yTicks.map((value, index) => (
                                    <span key={value} style={{ top: `${(index / (yTicks.length - 1)) * 100}%` }}>
                                        {formatNumber(value)}
                                    </span>
                                ))}
                            </div>
                            <div
                                className="chart-plot"
                                role="region"
                                aria-label={t('dashboard.activityTitle')}
                                tabIndex={0}
                            >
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
                                            className={`chart-bar-column ${index === days.length - 1 ? 'chart-bar-current' : ''} ${activeDay === item.day ? 'chart-bar-selected' : ''}`}
                                            style={
                                                {
                                                    '--bar-height': `${(item.count / axisTop) * 100}%`,
                                                    '--bar-index': index,
                                                } as CSSProperties
                                            }
                                            onMouseEnter={() => setHoveredDay(item.day)}
                                            onMouseLeave={() => setHoveredDay(null)}
                                            onFocus={() => setFocusedDay(item.day)}
                                            onBlur={() => setFocusedDay(null)}
                                            onClick={() =>
                                                setPinnedDay((current) => (current === item.day ? null : item.day))
                                            }
                                            aria-pressed={pinnedDay === item.day}
                                            aria-label={tn('dashboard.barAria', item.count, {
                                                day: formatDay(item.day),
                                            })}
                                        >
                                            <span className="chart-bar" aria-hidden />
                                            <span className="chart-x-label" aria-hidden>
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
                                <span className="status-dot status-good" aria-hidden /> {t('dashboard.activityCaption')}
                            </span>
                            <Link href="/messages">
                                {t('dashboard.exploreArchive')} <ArrowRight size={13} aria-hidden />
                            </Link>
                        </div>
                    </section>

                    <section className="rule-band verdict-section" aria-labelledby="dashboard-verdict-title">
                        <SectionHeading
                            index="02"
                            kicker={t('dashboard.verdictKicker')}
                            title={t('dashboard.verdictTitle')}
                            id="dashboard-verdict-title"
                        />
                        <div className="verdict-body">
                            <div className="verdict-share">
                                <strong>{totalVerdicts ? `${formatNumber(cleanPercent)}%` : '—'}</strong>
                                <span>
                                    {totalVerdicts
                                        ? t('dashboard.ringClean', { count: formatNumber(totalVerdicts) })
                                        : t('dashboard.ringEmpty')}
                                </span>
                            </div>
                            <div className="spectrum" role="img" aria-label={spectrumAria}>
                                {stats.cleanVerdicts > 0 && (
                                    <span
                                        className="spectrum-seg spectrum-seg-good"
                                        style={{ '--seg-grow': stats.cleanVerdicts } as CSSProperties}
                                    />
                                )}
                                {stats.deletedVerdicts > 0 && (
                                    <span
                                        className="spectrum-seg spectrum-seg-danger"
                                        style={{ '--seg-grow': stats.deletedVerdicts } as CSSProperties}
                                    />
                                )}
                                {stats.errorVerdicts > 0 && (
                                    <span
                                        className="spectrum-seg spectrum-seg-error"
                                        style={{ '--seg-grow': stats.errorVerdicts } as CSSProperties}
                                    />
                                )}
                                {totalVerdicts === 0 && <span className="spectrum-empty" />}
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
                                        <span className={`status-dot status-${item.tone}`} aria-hidden />
                                        {item.label}
                                    </span>
                                    <strong>{formatNumber(item.value)}</strong>
                                    <small>{sharePercent(item.value)}</small>
                                </div>
                            ))}
                        </div>
                        <div className="panel-footnote">
                            {totalVerdicts > 0 && (
                                <p>
                                    {t('dashboard.footnoteSummary', {
                                        clean: formatNumber(stats.cleanVerdicts),
                                        total: formatNumber(totalVerdicts),
                                        percent: cleanPercent,
                                    })}
                                </p>
                            )}
                            <p>{t('dashboard.footnoteBasis')}</p>
                            <p>{t('dashboard.footnoteDeleted')}</p>
                        </div>
                    </section>
                </div>

                <section className="rule-band overview-analysis-section" aria-labelledby="dashboard-recent-title">
                    <SectionHeading
                        index="03"
                        kicker={t('dashboard.recentKicker')}
                        title={t('dashboard.recentTitle')}
                        id="dashboard-recent-title"
                        aside={
                            <ButtonLink href="/moderation" variant="quiet" rightIcon={ArrowRight}>
                                {t('dashboard.allDecisions')}
                            </ButtonLink>
                        }
                    />
                    <p className="overview-analysis-intro">{t('dashboard.recentIntro')}</p>
                    {decisionsError && (
                        <ErrorBanner
                            message={`${decisionsError}${recentDecisions ? t('dashboard.recentStale') : ''}`}
                            retryLabel={t('common.retry')}
                            disabled={decisionsLoading || decisionsRefreshing}
                            onRetry={() => refreshDecisionsRef.current()}
                        />
                    )}
                    {decisionsRefreshing && !decisionsError && (
                        <RefreshBanner
                            message={t('dashboard.recentLoading')}
                            label={t('common.refresh')}
                            disabled={decisionsLoading || decisionsRefreshing}
                            onRefresh={() => refreshDecisionsRef.current()}
                        />
                    )}
                    {decisionsLoading && (
                        <p className="overview-analysis-empty" role="status" aria-live="polite">
                            <RefreshCw size={14} className="animate-spin" aria-hidden /> {t('dashboard.recentLoading')}
                        </p>
                    )}
                    <div className="overview-analysis-list" aria-busy={decisionsLoading || decisionsRefreshing}>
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
                                        <Badge tone={badge.tone}>{badge.label}</Badge>
                                    </div>
                                    <p className="overview-analysis-body">
                                        {decision.content
                                            ? readableText(decision.content) || (
                                                  <span className="record-meta">
                                                      {contentText(
                                                          decision.content,
                                                          t('dashboard.noContent'),
                                                          t('common.encryptedText'),
                                                      )}
                                                  </span>
                                              )
                                            : t('dashboard.noContent')}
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
                                        refreshKey={decisionRevisions[decision.message_id] ?? 0}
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

                <div className="split-band">
                    <section className="rule-band ranking-section" aria-labelledby="dashboard-channels-title">
                        <SectionHeading
                            index="04"
                            kicker={t('dashboard.channelsKicker')}
                            title={t('dashboard.channelsTitle')}
                            id="dashboard-channels-title"
                            aside={
                                <Badge tone="neutral">
                                    {tn('dashboard.channelsCount', leaderboards.topChannels.length)}
                                </Badge>
                            }
                        />
                        <div className="ranking-columns" aria-hidden>
                            <span>{t('dashboard.channelColumn')}</span>
                            <span>{t('dashboard.messageColumn')}</span>
                        </div>
                        {leaderboards.topChannels.map((channel, index) => (
                            <Link
                                href={`/messages?channelId=${encodeURIComponent(channel.channelId)}`}
                                className="ranking-row"
                                key={channel.channelId}
                            >
                                <span className="ranking-index">{String(index + 1).padStart(2, '0')}</span>
                                <span className="ranking-glyph" aria-hidden>
                                    <Hash size={16} />
                                </span>
                                <div className="ranking-main">
                                    <strong>{channel.name}</strong>
                                    <div className="ranking-meter" aria-hidden>
                                        <span
                                            style={{
                                                width: `${(channel.messageCount / maxChannel) * 100}%`,
                                            }}
                                        />
                                    </div>
                                </div>
                                <span className="ranking-value">{formatNumber(channel.messageCount)}</span>
                                <ArrowRight size={14} className="ranking-arrow" aria-hidden />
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
                        <Link href="/messages" className="ranking-bottom-link">
                            {t('dashboard.browseMessages')} <ArrowRight size={14} aria-hidden />
                        </Link>
                    </section>

                    <section className="rule-band ranking-section" aria-labelledby="dashboard-members-title">
                        <SectionHeading
                            index="05"
                            kicker={t('dashboard.membersKicker')}
                            title={t('dashboard.membersTitle')}
                            id="dashboard-members-title"
                            aside={
                                <Badge tone="neutral">
                                    {tn('dashboard.membersCount', leaderboards.topUsers.length)}
                                </Badge>
                            }
                        />
                        <div className="ranking-columns" aria-hidden>
                            <span>{t('dashboard.memberColumn')}</span>
                            <span>{t('dashboard.messageColumn')}</span>
                        </div>
                        {leaderboards.topUsers.map((user, index) => (
                            <div className="ranking-row" key={user.userId}>
                                <span className="ranking-index">{String(index + 1).padStart(2, '0')}</span>
                                <RecordAvatar name={user.username} index={index} />
                                <div className="ranking-main">
                                    <strong>{user.username}</strong>
                                    <div className="ranking-meter" aria-hidden>
                                        <span style={{ width: `${(user.messageCount / maxUser) * 100}%` }} />
                                    </div>
                                </div>
                                <span className="ranking-value">{formatNumber(user.messageCount)}</span>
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
                        <div className="ranking-bottom-note">{t('dashboard.rankingNote')}</div>
                    </section>
                </div>
            </div>
        </>
    );
}
