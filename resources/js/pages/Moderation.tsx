import { Head } from '@inertiajs/react';
import { useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { type MessageExtrasData, MessageExtras } from '@/components/MessageExtras';
import { Band, Rule } from '@/components/ui/surface';
import { Readout, Tally, ChapterHead, Kicker } from '@/components/ui/typography';
import { StatusDot, VerdictChip } from '@/components/ui/status';
import { SiftTabs } from '@/components/ui/controls';
import { VoidState } from '@/components/ui/empty';
import { PersonMark } from '@/components/ui/identity';
import { Message, Verdict, Clock, Close, Dot } from '@/icons';
import { fetchJson } from '@/lib/api';
import { compareVerdictsNewestFirst } from '@/lib/feed-merge';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';
import { contentText, isUnreadable, readableText } from '@/lib/readable';
import { useCoalescedLoader } from '@/lib/use-coalesced-loader';
import { type CursorPage, useCursorFeed } from '@/lib/use-cursor-feed';
import { useRealtimeCards } from '@/lib/use-realtime-cards';
import { actionLabel, actionStatusBadge, verdictBadge } from '@/lib/verdicts';

interface VerdictItem {
    message_id: string;
    status: string;
    ai_status?: string | null;
    reason: string | null;
    analysis?: string | null;
    confidence?: number | null;
    action: string | null;
    categories: string[];
    created_at: number;
    username: string;
    content: string;
    extras?: MessageExtrasData | null;
}

interface ActionItem {
    id: string;
    message_id: string | null;
    action_type: string;
    reason: string | null;
    status: string;
    created_at: number;
    executed_at?: number | null;
    error?: string | null;
}

interface ModerationProps {
    stats: { total: number; deleted: number; clean: number; error: number };
    queue: { pending: number; claimed: number; retryWait: number; dead: number; analyzed: number };
    coverage: { total: number; completed: number; coverageRate: number };
    verdicts: { items: VerdictItem[]; nextCursor: string | null };
    actions: { items: ActionItem[] };
}

export default function Moderation({
    stats: initialStats,
    queue: initialQueue,
    coverage: initialCoverage,
    verdicts,
    actions: initialActions,
}: ModerationProps) {
    const { t, tn } = useI18n();
    const { formatNumber, formatDateTime } = useFormatters();
    const [stats, setStats] = useState(initialStats);
    const [queue, setQueue] = useState(initialQueue);
    const [coverage, setCoverage] = useState(initialCoverage);
    const [actions, setActions] = useState(initialActions);
    const [cardError, setCardError] = useState('');
    const [summaryError, setSummaryError] = useState('');
    const [actionsError, setActionsError] = useState('');
    const [revisions, setRevisions] = useState<Record<string, number>>({});
    const [statusFilter, setStatusFilter] = useState('');
    const statusRef = useRef('');

    const feed = useCursorFeed<VerdictItem, string, CursorPage<VerdictItem>>({
        initialItems: verdicts.items,
        initialCursor: verdicts.nextCursor,
        initialFilter: '',
        keyOf: (item) => item.message_id,
        compare: compareVerdictsNewestFirst,
        errorMessage: t('moderation.loadFailed'),
        load: async (status, cursor, signal) => {
            const params = new URLSearchParams();
            if (status) params.set('status', status);
            if (cursor) params.set('cursor', cursor);
            const response = await fetch(`/api/v1/moderation/verdicts?${params}`, { signal });
            if (!response.ok) throw new Error(t('moderation.loadFailed'));
            return (await response.json()) as CursorPage<VerdictItem>;
        },
    });

    const summaryLoader = useCoalescedLoader(async (signal) => {
        try {
            const [nextStats, nextQueue, nextCoverage] = await Promise.all([
                fetchJson<ModerationProps['stats']>('/api/v1/moderation/stats', signal),
                fetchJson<ModerationProps['queue']>('/api/v1/moderation/queue', signal),
                fetchJson<ModerationProps['coverage']>('/api/v1/moderation/coverage?days=7', signal),
            ]);
            if (signal.aborted) return;
            setStats(nextStats);
            setQueue(nextQueue);
            setCoverage(nextCoverage);
            setSummaryError('');
        } catch {
            if (!signal.aborted) setSummaryError(t('common.realtimeFailed'));
        }
    }, 250);

    const actionsLoader = useCoalescedLoader(async (signal) => {
        try {
            const next = await fetchJson<{ items: ActionItem[] }>('/api/v1/moderation/actions?limit=25', signal);
            if (signal.aborted) return;
            setActions(next);
            setActionsError('');
        } catch {
            if (!signal.aborted) setActionsError(t('common.realtimeFailed'));
        }
    }, 250);

    const bumpRevision = (id: string) => setRevisions((previous) => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }));

    const cardSync = useRealtimeCards({
        errorMessage: t('common.realtimeFailed'),
        onError: setCardError,
        onRecover: () => setCardError(''),
        onEvent: (kind) => {
            if (kind === 'action') actionsLoader.schedule();
            else summaryLoader.schedule();
        },
        onDeleted: (id) => bumpRevision(id),
        onCard: (id, card) => {
            if (!card || !card.verdict_status) {
                feed.removeItem(id);
                return;
            }
            const item: VerdictItem = {
                message_id: card.id,
                status: card.verdict_status,
                ai_status: card.ai_status,
                reason: card.verdict_reason,
                analysis: card.verdict_analysis,
                confidence: card.verdict_confidence,
                action: card.verdict_action,
                categories: card.verdict_categories,
                created_at: card.verdict_created_at ?? card.created_at,
                username: card.username,
                content: card.content,
                extras: card.extras,
            };
            if (feed.appliedFilter && item.status !== feed.appliedFilter) {
                feed.removeItem(id);
                return;
            }
            feed.upsertItem(item);
            bumpRevision(id);
        },
    });

    const stations: {
        label: string;
        value: number;
        tone: 'ok' | 'warn' | 'danger' | 'info' | 'muted';
        description: string;
    }[] = [
        {
            label: t('moderation.stationPending'),
            value: queue.pending,
            tone: 'muted',
            description: t('moderation.stationPendingNote'),
        },
        {
            label: t('moderation.stationClaimed'),
            value: queue.claimed,
            tone: 'ok',
            description: t('moderation.stationClaimedNote'),
        },
        {
            label: t('moderation.stationRetry'),
            value: queue.retryWait,
            tone: 'warn',
            description: t('moderation.stationRetryNote'),
        },
        {
            label: t('moderation.stationDead'),
            value: queue.dead,
            tone: 'danger',
            description: t('moderation.stationDeadNote'),
        },
        {
            label: t('moderation.stationAnalyzed'),
            value: queue.analyzed,
            tone: 'ok',
            description: t('moderation.stationAnalyzedNote'),
        },
    ];
    const filters = [
        { value: '', label: t('moderation.filterAll'), count: stats.total },
        { value: 'deleted', label: t('moderation.filterDeleted'), count: stats.deleted },
        { value: 'clean', label: t('moderation.filterClean'), count: stats.clean },
        { value: 'error', label: t('moderation.filterError'), count: stats.error },
    ];
    const successRate = Math.min(100, Math.max(0, coverage.coverageRate));
    const failedAttempts = Math.max(0, coverage.total - coverage.completed);

    return (
        <>
            <Head title={t('moderation.title')} />
            <Band className="moderation-page">
                {/* Poster band */}
                <div className="poster-band">
                    <Readout label={t('moderation.statTotal')}>{formatNumber(stats.total)}</Readout>
                    <Tally>{formatNumber(stats.clean)}</Tally>
                </div>
                <Rule />

                {/* Queue band: stations on a path */}
                <section className="queue-band" aria-labelledby="pipeline-title">
                    <div className="band-head">
                        <div id="pipeline-title" className="archive-title-wrapper">
                            <Kicker>{t('moderation.queueKicker')}</Kicker>
                        </div>
                        <ChapterHead>{t('moderation.queueTitle')}</ChapterHead>
                        <span className="queue-badge">
                            <Message size={13} aria-hidden />
                            {t('moderation.queueBadge')}
                        </span>
                    </div>
                    <div className="station-path">
                        {stations.map((station) => (
                            <div key={station.label} className="station">
                                <div className={`station-dot ${station.value > 0 ? 'filled' : ''}`} />
                                <div className="station-label">
                                    <div className="station-name">{station.label}</div>
                                    <strong className="station-number">{formatNumber(station.value)}</strong>
                                </div>
                                <p className="station-description">{station.description}</p>
                            </div>
                        ))}
                    </div>
                    <div className="coverage-band">
                        <div className="coverage-head">
                            <div>
                                <strong>{t('moderation.coverageTitle')}</strong>
                                <span>{t('moderation.coverageNote')}</span>
                            </div>
                            <strong>{coverage.total > 0 ? `${successRate}%` : '—'}</strong>
                        </div>
                        <div
                            className="coverage-gauge"
                            role="meter"
                            aria-label={t('moderation.coverageAria')}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={successRate}
                            aria-valuetext={coverage.total > 0 ? `${successRate}%` : t('moderation.coverageEmpty')}
                        >
                            <div className="coverage-gauge-tick" style={{ left: `${successRate}%` }} />
                        </div>
                        <div className="coverage-label">
                            {t('moderation.coverageDetail', {
                                completed: formatNumber(coverage.completed),
                                total: formatNumber(coverage.total),
                                failed: formatNumber(failedAttempts),
                            })}
                        </div>
                    </div>
                </section>
                <Rule />

                <div className="moderation-columns">
                    {/* Verdicts band */}
                    <section className="verdicts-band" aria-labelledby="verdict-title">
                        <div className="band-head">
                            <div id="verdict-title" className="archive-title-wrapper">
                                <Kicker>{t('moderation.verdictKicker')}</Kicker>
                            </div>
                            <ChapterHead>{t('moderation.verdictTitle')}</ChapterHead>
                            <Verdict size={17} className="band-icon" aria-hidden />
                        </div>
                        <SiftTabs
                            tabs={filters.map((f) => ({ key: f.value, label: f.label, count: f.count }))}
                            activeKey={statusFilter}
                            onChange={(key) => {
                                statusRef.current = key;
                                setStatusFilter(key);
                                feed.reload(key);
                            }}
                        />
                        {feed.refreshAvailable && (
                            <div className="refresh-banner" role="status" aria-live="polite">
                                <span>{t('moderation.newVerdicts')}</span>
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={feed.loading}
                                    onClick={() => feed.reload(feed.appliedFilter)}
                                >
                                    {t('common.refresh')}
                                </button>
                            </div>
                        )}
                        {(cardError || summaryError || actionsError) && (
                            <div className="error-banner" role="alert" aria-live="assertive">
                                <span>{cardError || summaryError || actionsError}</span>
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    onClick={() => {
                                        setCardError('');
                                        setSummaryError('');
                                        setActionsError('');
                                        cardSync.retry();
                                        summaryLoader.runNow();
                                        actionsLoader.runNow();
                                    }}
                                >
                                    {t('common.retry')}
                                </button>
                            </div>
                        )}
                        {feed.error && (
                            <div className="error-banner" role="alert" aria-live="assertive">
                                <span>{`${feed.error}${feed.appliedFilter !== statusFilter ? t('messages.staleResults') : ''}`}</span>
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={feed.loading}
                                    onClick={feed.retryFailed}
                                >
                                    {t('common.retry')}
                                </button>
                            </div>
                        )}
                        <div className="records-toolbar">
                            <span>
                                {t('moderation.showing', {
                                    filter:
                                        filters
                                            .find((filter) => filter.value === feed.appliedFilter)
                                            ?.label.toLowerCase() ?? t('moderation.showingFallback'),
                                })}
                                {feed.loading && statusFilter !== feed.appliedFilter ? t('messages.staleFilter') : ''}
                            </span>
                            <span>{t('messages.newestFirst')}</span>
                        </div>
                        <div className="message-wire" aria-busy={feed.loading}>
                            {feed.items.map((verdict) => {
                                const badge = verdictBadge(t, verdict.status, verdict.action, verdict.ai_status);
                                return (
                                    <article key={verdict.message_id} className="verdict-row wire-row">
                                        <div className="verdict-head">
                                            <PersonMark name={verdict.username} index={0} />
                                            <div className="verdict-head-main">
                                                <strong>{verdict.username}</strong>
                                                <time dateTime={new Date(verdict.created_at).toISOString()}>
                                                    {formatDateTime(verdict.created_at)}
                                                </time>
                                            </div>
                                            <VerdictChip
                                                status={mapVerdictChipStatus(badge.tone)}
                                                label={badge.label}
                                            />
                                        </div>
                                        <p className="verdict-body">
                                            {verdict.content ? (
                                                readableText(verdict.content) || (
                                                    <span className="record-meta">
                                                        {contentText(
                                                            verdict.content,
                                                            t('messages.noText'),
                                                            t('common.encryptedText'),
                                                        )}
                                                    </span>
                                                )
                                            ) : (
                                                <span className="record-meta">{t('messages.noText')}</span>
                                            )}
                                        </p>
                                        <MessageExtras extras={verdict.extras} />
                                        <div className="verdict-footer">
                                            <span className="message-id">
                                                {t('messages.messageId', { id: verdict.message_id })}
                                            </span>
                                        </div>
                                        <AnalysisSummary
                                            messageId={verdict.message_id}
                                            status={verdict.status}
                                            aiStatus={verdict.ai_status}
                                            reason={verdict.reason}
                                            analysis={verdict.analysis}
                                            confidence={verdict.confidence}
                                            categories={verdict.categories}
                                            action={verdict.action}
                                            refreshKey={revisions[verdict.message_id] ?? 0}
                                        />
                                    </article>
                                );
                            })}
                            {feed.items.length === 0 && !feed.loading && !feed.error && (
                                <VoidState
                                    title={
                                        feed.appliedFilter
                                            ? t('moderation.emptyFilteredTitle')
                                            : t('moderation.emptyTitle')
                                    }
                                    body={
                                        feed.appliedFilter
                                            ? t('moderation.emptyFilteredBody')
                                            : t('moderation.emptyBody')
                                    }
                                    icon={<Verdict size={30} aria-hidden />}
                                />
                            )}
                        </div>
                        <div className="pagination-footer">
                            <span role="status" aria-live="polite">
                                {feed.loading ? t('moderation.updating') : tn('moderation.loaded', feed.items.length)}
                            </span>
                            {feed.nextCursor ? (
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={feed.loading}
                                    onClick={feed.loadMore}
                                >
                                    {t('moderation.loadOlder')}
                                </button>
                            ) : (
                                <span className="record-meta">{t('moderation.endOfLog')}</span>
                            )}
                        </div>
                    </section>

                    {/* Actions band */}
                    <aside className="actions-band" aria-labelledby="actions-title">
                        <div className="band-head">
                            <div id="actions-title" className="archive-title-wrapper">
                                <Kicker>{t('moderation.actionsKicker')}</Kicker>
                            </div>
                            <ChapterHead>{t('moderation.actionsTitle')}</ChapterHead>
                            <p className="band-subtitle">{t('moderation.actionsSubtitle')}</p>
                        </div>
                        <div className="action-list">
                            {actions.items.map((action) => {
                                const presentation = actionStatusBadge(t, action.status);
                                return (
                                    <article key={action.id} className="action-row wire-row">
                                        <div className="action-icon">
                                            {presentation.tone === 'good' ? (
                                                <Close size={15} aria-hidden />
                                            ) : presentation.tone === 'danger' ? (
                                                <Dot size={15} aria-hidden />
                                            ) : (
                                                <Clock size={15} aria-hidden />
                                            )}
                                        </div>
                                        <div className="action-copy">
                                            <strong>{actionLabel(t, action.action_type)}</strong>
                                            <span className={`badge badge-${presentation.tone}`}>
                                                <StatusDot tone={mapStatusDot(presentation.tone)} />
                                                {presentation.label}
                                            </span>
                                            <p>
                                                <span className="action-reason-label">
                                                    {t('moderation.actionReason')}
                                                </span>
                                                {readableText(action.reason) ||
                                                    (isUnreadable(action.reason)
                                                        ? t('common.encryptedText')
                                                        : t('moderation.actionReasonMissing'))}
                                            </p>
                                            {action.error && (
                                                <p className="action-error">
                                                    <span className="action-reason-label">
                                                        {t('moderation.actionError')}
                                                    </span>
                                                    {action.error}
                                                </p>
                                            )}
                                            {action.message_id && (
                                                <span className="message-id">
                                                    {t('messages.messageId', { id: action.message_id })}
                                                </span>
                                            )}
                                            <div className="action-meta">
                                                <span className="action-time">
                                                    {t('moderation.recordedAt', {
                                                        time: formatDateTime(action.created_at),
                                                    })}
                                                </span>
                                                <span className="action-time">
                                                    {action.executed_at
                                                        ? t('moderation.executedAt', {
                                                              time: formatDateTime(action.executed_at),
                                                          })
                                                        : t('moderation.executionNotRecorded')}
                                                </span>
                                            </div>
                                        </div>
                                    </article>
                                );
                            })}
                            {actions.items.length === 0 && !actionsError && (
                                <VoidState
                                    title={t('moderation.actionsEmptyTitle')}
                                    body={t('moderation.actionsEmptyBody')}
                                    icon={<Verdict size={24} aria-hidden />}
                                />
                            )}
                        </div>
                        <div className="audit-note">
                            <Verdict size={14} aria-hidden />
                            <span>{t('moderation.auditNote')}</span>
                        </div>
                    </aside>
                </div>
            </Band>
        </>
    );
}

function mapVerdictChipStatus(tone: string): 'ok' | 'warn' | 'danger' | 'info' {
    if (tone === 'good') return 'ok';
    if (tone === 'danger') return 'danger';
    if (tone === 'error') return 'danger';
    return 'info';
}

function mapStatusDot(tone: string): 'ok' | 'warn' | 'danger' | 'info' | 'muted' {
    if (tone === 'good') return 'ok';
    if (tone === 'danger') return 'danger';
    if (tone === 'error') return 'danger';
    return 'muted';
}
