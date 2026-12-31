import { Head, Link } from '@inertiajs/react';
import { useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { Band, Rule } from '@/components/ui/surface';
import { Readout, Tally, Folio, WireLabel, ChapterHead, Kicker } from '@/components/ui/typography';
import { StatusDot, VerdictChip } from '@/components/ui/status';
import { VoidState } from '@/components/ui/empty';
import { PersonMark } from '@/components/ui/identity';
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
    const [decisionRevisions, setDecisionRevisions] = useState<Record<string, number>>({});
    const [recentDecisions, setRecentDecisions] = useState<RecentDecision[] | null>(null);
    const [decisionsLoading, setDecisionsLoading] = useState(true);
    const [decisionsRefreshing, setDecisionsRefreshing] = useState(false);
    const [decisionsError, setDecisionsError] = useState('');

    const totalActivity = activity.reduce((sum, item) => sum + item.count, 0);
    const totalVerdicts = stats.cleanVerdicts + stats.deletedVerdicts + stats.errorVerdicts;
    const cleanPercent = totalVerdicts ? Math.round((stats.cleanVerdicts / totalVerdicts) * 100) : 0;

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
        } catch {
            // swallow overview loader errors silently
        }
    }, 250);

    const refreshDecisionsRef = useRef<() => void>(() => {});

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
            if (!hasDecisionsRef.current) setDecisionsLoading(true);
            else setDecisionsRefreshing(true);
            setDecisionsError('');
            try {
                const response = await fetch('/api/v1/moderation/verdicts?limit=5', { signal: controller.signal });
                if (!response.ok) throw new Error(t('dashboard.recentFailed'));
                const data = (await response.json()) as { items: RecentDecision[] };
                if (!disposed) {
                    hasDecisionsRef.current = true;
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

        let hasDecisionsRef = { current: false };
        refreshDecisionsRef.current = requestRefresh;
        requestRefresh();
        return () => {
            disposed = true;
            controller?.abort();
            refreshDecisionsRef.current = () => {};
        };
    }, [t]);

    return (
        <>
            <Head title={t('dashboard.title')} />
            <Band className="dashboard-page">
                {/* Poster band: primary figure + outlined secondary figure */}
                <div className="poster-band">
                    <div className="poster-figure">
                        <Readout label={t('dashboard.statMessages')}>{formatNumber(stats.totalMessages)}</Readout>
                        <Tally>{formatNumber(stats.activeUsers)}</Tally>
                    </div>
                    <p className="poster-note">{t('dashboard.statMessagesNote')}</p>
                </div>
                <Rule />

                {/* Verdict share band: stacked horizontal bar */}
                <section className="verdict-band">
                    <div className="band-head">
                        <Kicker>{t('dashboard.verdictKicker')}</Kicker>
                        <ChapterHead>{t('dashboard.verdictTitle')}</ChapterHead>
                    </div>
                    <div className="verdict-share">
                        <strong>{totalVerdicts ? formatNumber(cleanPercent) : '—'}</strong>
                        <span>
                            {totalVerdicts
                                ? t('dashboard.ringClean', { count: formatNumber(totalVerdicts) })
                                : t('dashboard.ringEmpty')}
                        </span>
                    </div>
                    <div
                        className="stacked-bar"
                        role="img"
                        aria-label={`${t('dashboard.legendClean')} ${cleanPercent}% · ${t('dashboard.legendDeleted')} · ${t('dashboard.legendError')}`}
                    >
                        {stats.cleanVerdicts > 0 && (
                            <div
                                className="stacked-bar-seg"
                                style={{
                                    left: '0%',
                                    width: `${(stats.cleanVerdicts / Math.max(1, totalVerdicts)) * 100}%`,
                                }}
                                aria-label={t('dashboard.legendClean')}
                            />
                        )}
                        {stats.deletedVerdicts > 0 && (
                            <div
                                className="stacked-bar-seg"
                                style={{
                                    left: `${(stats.cleanVerdicts / Math.max(1, totalVerdicts)) * 100}%`,
                                    width: `${(stats.deletedVerdicts / Math.max(1, totalVerdicts)) * 100}%`,
                                }}
                                aria-label={t('dashboard.legendDeleted')}
                            />
                        )}
                        {stats.errorVerdicts > 0 && (
                            <div
                                className="stacked-bar-seg"
                                style={{
                                    left: `${((stats.cleanVerdicts + stats.deletedVerdicts) / Math.max(1, totalVerdicts)) * 100}%`,
                                    width: `${(stats.errorVerdicts / Math.max(1, totalVerdicts)) * 100}%`,
                                }}
                                aria-label={t('dashboard.legendError')}
                            />
                        )}
                        {totalVerdicts === 0 && <div className="stacked-bar-seg stacked-bar-empty" />}
                    </div>
                    <div className="verdict-legend">
                        {[
                            { label: t('dashboard.legendClean'), value: stats.cleanVerdicts, tone: 'ok' as const },
                            {
                                label: t('dashboard.legendDeleted'),
                                value: stats.deletedVerdicts,
                                tone: 'danger' as const,
                            },
                            { label: t('dashboard.legendError'), value: stats.errorVerdicts, tone: 'danger' as const },
                        ].map((item) => (
                            <div key={item.label} className="legend-item">
                                <StatusDot tone={item.tone} />
                                <span className="legend-label">{item.label}</span>
                                <strong>{formatNumber(item.value)}</strong>
                                <small>
                                    {totalVerdicts
                                        ? `${formatNumber(Number(((item.value / totalVerdicts) * 100).toFixed(1)))}%`
                                        : '—'}
                                </small>
                            </div>
                        ))}
                    </div>
                    <div className="panel-footnote">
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
                <Rule />

                {/* Activity band: single wire lane over 14 days */}
                <section className="activity-band">
                    <div className="band-head">
                        <Kicker>{t('dashboard.activityKicker')}</Kicker>
                        <ChapterHead>{t('dashboard.activityTitle')}</ChapterHead>
                    </div>
                    <div className="activity-summary">
                        <strong>{formatNumber(totalActivity)}</strong>
                        <span>{tn('dashboard.activitySummary', totalActivity)}</span>
                    </div>
                    <div className="wire-grid" role="group" aria-label={t('dashboard.activityAria')}>
                        {activity.length === 0 && <div className="chart-no-data">{t('dashboard.activityEmpty')}</div>}
                        {activity.map((item) => (
                            <div key={item.day} className="wire-row wire-day">
                                <div className="wire-track">
                                    <div
                                        className="wire-lane"
                                        style={{
                                            width: `${Math.max(1, Math.round(item.count / Math.max(1, ...activity.map((a) => a.count)) || 1) * 100)}%`,
                                        }}
                                    />
                                </div>
                                <div className="wire-meta">
                                    <WireLabel>{formatDay(item.day)}</WireLabel>
                                    <span className="wire-count">{formatNumber(item.count)}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                    <div className="activity-caption">
                        <StatusDot tone="ok" />
                        <span>{t('dashboard.activityCaption')}</span>
                        <Link href="/messages">{t('dashboard.exploreArchive')}</Link>
                    </div>
                </section>
                <Rule />

                {/* Leaderboards band: typographic index rows */}
                <section className="leaderboards-band">
                    <div className="leaderboard-columns">
                        <div className="leaderboard-column">
                            <div className="band-head">
                                <Kicker>{t('dashboard.channelsKicker')}</Kicker>
                                <ChapterHead>{t('dashboard.channelsTitle')}</ChapterHead>
                            </div>
                            <div className="wire-grid">
                                {leaderboards.topChannels.map((channel, index) => (
                                    <Link
                                        key={channel.channelId}
                                        href={`/messages?channelId=${encodeURIComponent(channel.channelId)}`}
                                        className="wire-row wire-leaderboard"
                                    >
                                        <Folio>{String(index + 1).padStart(2, '0')}</Folio>
                                        <div className="wire-body">
                                            <strong>{channel.name}</strong>
                                            <span className="wire-meta">
                                                <WireLabel>{t('dashboard.channelColumn')}</WireLabel>
                                                {formatNumber(channel.messageCount)}
                                            </span>
                                        </div>
                                    </Link>
                                ))}
                                {leaderboards.topChannels.length === 0 && (
                                    <VoidState
                                        title={t('dashboard.channelsEmptyTitle')}
                                        body={t('dashboard.channelsEmptyBody')}
                                        icon={<PersonMark name={t('dashboard.channelsTitle')} index={0} />}
                                    />
                                )}
                            </div>
                            <Link href="/messages" className="panel-bottom-link">
                                {t('dashboard.browseMessages')}
                            </Link>
                        </div>
                        <div className="leaderboard-column">
                            <div className="band-head">
                                <Kicker>{t('dashboard.membersKicker')}</Kicker>
                                <ChapterHead>{t('dashboard.membersTitle')}</ChapterHead>
                            </div>
                            <div className="wire-grid">
                                {leaderboards.topUsers.map((user, index) => (
                                    <div key={user.userId} className="wire-row wire-leaderboard">
                                        <Folio>{String(index + 1).padStart(2, '0')}</Folio>
                                        <div className="wire-body">
                                            <strong>{user.username}</strong>
                                            <span className="wire-meta">
                                                <WireLabel>{t('dashboard.memberColumn')}</WireLabel>
                                                {formatNumber(user.messageCount)}
                                            </span>
                                        </div>
                                    </div>
                                ))}
                                {leaderboards.topUsers.length === 0 && (
                                    <VoidState
                                        title={t('dashboard.membersEmptyTitle')}
                                        body={t('dashboard.membersEmptyBody')}
                                        icon={<PersonMark name={t('dashboard.membersTitle')} index={0} />}
                                    />
                                )}
                            </div>
                            <div className="panel-bottom-note">{t('dashboard.rankingNote')}</div>
                        </div>
                    </div>
                </section>
                <Rule />

                {/* Recent decisions band */}
                <section className="recent-decisions-band">
                    <div className="band-head">
                        <Kicker>{t('dashboard.recentKicker')}</Kicker>
                        <ChapterHead>{t('dashboard.recentTitle')}</ChapterHead>
                        <Link href="/moderation" className="band-action">
                            {t('dashboard.allDecisions')}
                        </Link>
                    </div>
                    <p className="band-intro">{t('dashboard.recentIntro')}</p>
                    {decisionsError && (
                        <div className="error-banner" role="alert" aria-live="assertive">
                            <span>{`${decisionsError}${recentDecisions ? t('dashboard.recentStale') : ''}`}</span>
                        </div>
                    )}
                    {decisionsLoading && (
                        <p className="loading-status" role="status" aria-live="polite">
                            <StatusDot tone="muted" /> {t('dashboard.recentLoading')}
                        </p>
                    )}
                    <div className="decision-list" aria-busy={decisionsLoading || decisionsRefreshing}>
                        {recentDecisions?.map((decision) => {
                            const badge = dashboardStatusBadge(t, decision.status);
                            return (
                                <article key={decision.message_id} className="decision-row">
                                    <div className="decision-header">
                                        <PersonMark name={decision.username} index={0} />
                                        <div>
                                            <strong>{decision.username}</strong>
                                            <time dateTime={new Date(decision.created_at).toISOString()}>
                                                {formatDateTime(decision.created_at)}
                                            </time>
                                        </div>
                                        <VerdictChip status={mapVerdictStatus(decision.status)} label={badge.label} />
                                    </div>
                                    <p className="decision-body">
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
                        {recentDecisions?.length === 0 && !decisionsLoading && !decisionsError && (
                            <VoidState
                                title={t('dashboard.recentEmptyTitle')}
                                body={t('dashboard.recentEmptyBody')}
                                icon={<StatusDot tone="ok" />}
                            />
                        )}
                    </div>
                    <div className="panel-note">
                        <StatusDot tone="ok" />
                        <span>{t('dashboard.note')}</span>
                        <Link href="/moderation">{t('dashboard.viewDecisions')}</Link>
                    </div>
                </section>
            </Band>
        </>
    );
}

function mapVerdictStatus(status: string): 'ok' | 'warn' | 'danger' | 'info' {
    if (status === 'clean') return 'ok';
    if (status === 'deleted' || status === 'error') return 'danger';
    return 'info';
}
