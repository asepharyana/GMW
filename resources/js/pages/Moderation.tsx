import { Head, router, usePage } from '@inertiajs/react';
import { ArrowDown, RefreshCw, Shield, ShieldCheck } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { type MessageExtrasData, MessageExtras } from '@/components/MessageExtras';
import {
    Badge,
    Button,
    EmptyState,
    ErrorBanner,
    FilterTabs,
    PageHeader,
    Readout,
    RecordAvatar,
    RefreshBanner,
    SectionHeading,
    StatusDot,
} from '@/components/ui';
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

const STATUS_FILTERS = ['', 'deleted', 'clean', 'error'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

function statusFromQuery(query: string): StatusFilter {
    const value = new URLSearchParams(query).get('status') ?? '';
    return (STATUS_FILTERS as readonly string[]).includes(value) ? (value as StatusFilter) : '';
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
    const { url } = usePage();
    const urlQuery = url.split('?')[1]?.split('#')[0] ?? '';
    const urlStatus = statusFromQuery(urlQuery);

    const [stats, setStats] = useState(initialStats);
    const [queue, setQueue] = useState(initialQueue);
    const [coverage, setCoverage] = useState(initialCoverage);
    const [actions, setActions] = useState(initialActions);
    const [cardError, setCardError] = useState('');
    const [summaryError, setSummaryError] = useState('');
    const [actionsError, setActionsError] = useState('');
    const [revisions, setRevisions] = useState<Record<string, number>>({});
    const [statusFilter, setStatusFilter] = useState<StatusFilter>(urlStatus);
    const statusRef = useRef<StatusFilter>(urlStatus);
    const previousUrlStatus = useRef<StatusFilter | null>(null);

    const feed = useCursorFeed<VerdictItem, StatusFilter, CursorPage<VerdictItem>>({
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

    useEffect(() => {
        const firstVisit = previousUrlStatus.current === null;
        previousUrlStatus.current = urlStatus;
        if (firstVisit) {
            if (urlStatus) {
                statusRef.current = urlStatus;
                setStatusFilter(urlStatus);
                feed.reload(urlStatus);
            }
            return;
        }
        if (urlStatus !== statusRef.current) {
            statusRef.current = urlStatus;
            setStatusFilter(urlStatus);
            feed.reload(urlStatus);
        }
    }, [urlStatus, feed.reload]);

    function selectStatus(status: StatusFilter) {
        statusRef.current = status;
        setStatusFilter(status);
        feed.reload(status);
        const nextQuery = status ? `status=${encodeURIComponent(status)}` : '';
        if (nextQuery !== urlQuery) {
            router.visit(nextQuery ? `/moderation?${nextQuery}` : '/moderation', {
                replace: true,
                preserveState: true,
                preserveScroll: true,
            });
        }
    }

    function refreshAll() {
        summaryLoader.runNow();
        actionsLoader.runNow();
        feed.reload(statusRef.current);
    }

    const stations: Array<{
        label: string;
        value: number;
        tone: 'neutral' | 'warn';
        description: string;
    }> = [
        {
            label: t('moderation.stationPending'),
            value: queue.pending,
            tone: 'neutral',
            description: t('moderation.stationPendingNote'),
        },
        {
            label: t('moderation.stationClaimed'),
            value: queue.claimed,
            tone: 'warn',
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
            tone: 'warn',
            description: t('moderation.stationDeadNote'),
        },
        {
            label: t('moderation.stationAnalyzed'),
            value: queue.analyzed,
            tone: 'neutral',
            description: t('moderation.stationAnalyzedNote'),
        },
    ];
    const filters: Array<{ value: StatusFilter; label: string; count: number }> = [
        { value: '', label: t('moderation.filterAll'), count: stats.total },
        { value: 'deleted', label: t('moderation.filterDeleted'), count: stats.deleted },
        { value: 'clean', label: t('moderation.filterClean'), count: stats.clean },
        { value: 'error', label: t('moderation.filterError'), count: stats.error },
    ];
    const inFlight = queue.pending + queue.claimed + queue.retryWait;
    const successRate = Math.min(100, Math.max(0, coverage.coverageRate));
    const failedAttempts = Math.max(0, coverage.total - coverage.completed);
    const visibleActions = actions.items.slice(0, 5);
    const remainingActions = actions.items.slice(5);

    function renderAction(action: ActionItem) {
        const presentation = actionStatusBadge(t, action.status);
        const reason =
            readableText(action.reason) ||
            (isUnreadable(action.reason) ? t('common.encryptedText') : t('moderation.actionReasonMissing'));
        return (
            <li key={action.id} className="ledger-row">
                <div>
                    <strong>{actionLabel(t, action.action_type)}</strong>
                    <Badge tone={presentation.tone} dot>
                        {presentation.label}
                    </Badge>
                </div>
                <p>
                    <span>{t('moderation.actionReason')}</span>
                    {reason}
                </p>
                {action.error && (
                    <p data-action-error>
                        <span>{t('moderation.actionError')}</span>
                        {action.error}
                    </p>
                )}
                {action.message_id && (
                    <span className="record-id">{t('messages.messageId', { id: action.message_id })}</span>
                )}
                <p className="record-meta">
                    <span>{t('moderation.recordedAt', { time: formatDateTime(action.created_at) })}</span>
                    <span>
                        {action.executed_at
                            ? t('moderation.executedAt', { time: formatDateTime(action.executed_at) })
                            : t('moderation.executionNotRecorded')}
                    </span>
                </p>
            </li>
        );
    }

    return (
        <>
            <Head title={t('moderation.title')} />
            <div className="page-stack moderation-page">
                <PageHeader
                    title={t('moderation.heading')}
                    intro={t('moderation.intro')}
                    actions={
                        <Button variant="quiet" leftIcon={RefreshCw} disabled={feed.loading} onClick={refreshAll}>
                            {t('common.refresh')}
                        </Button>
                    }
                />

                <section className="rule-band" aria-labelledby="pipeline-title">
                    <SectionHeading
                        index="01"
                        kicker={t('moderation.queueKicker')}
                        title={t('moderation.queueTitle')}
                        id="pipeline-title"
                        aside={<Badge tone="neutral">{t('moderation.queueBadge')}</Badge>}
                    />
                    <div className="pipeline-layout">
                        <div>
                            <Readout
                                label={t('moderation.inFlight')}
                                value={formatNumber(inFlight)}
                                note={t('moderation.inFlightNote')}
                                variant="poster"
                                ariaLabel={t('moderation.inFlightAria')}
                            />
                            <Readout
                                label={t('moderation.recoveryLabel')}
                                value={formatNumber(queue.dead)}
                                note={t('moderation.recoveryNote')}
                                variant="outline"
                            />
                        </div>
                        <div>
                            <ol className="station-path" aria-label={t('moderation.pipelineAria')}>
                                {stations.map((station) => (
                                    <li key={station.label} className="station">
                                        <div>
                                            <span className="record-meta">
                                                <StatusDot tone={station.tone} />
                                                {station.label}
                                            </span>
                                            <strong>{formatNumber(station.value)}</strong>
                                        </div>
                                        <p>{station.description}</p>
                                    </li>
                                ))}
                            </ol>
                            <div className="coverage-block">
                                <div className="coverage-heading">
                                    <div>
                                        <strong>{t('moderation.coverageTitle')}</strong>
                                        <span>{t('moderation.coverageNote')}</span>
                                    </div>
                                    <strong>{coverage.total > 0 ? `${successRate}%` : '—'}</strong>
                                </div>
                                <div
                                    className={`coverage-track ${coverage.total === 0 ? 'coverage-track-empty' : ''}`}
                                    role="meter"
                                    aria-label={t('moderation.coverageAria')}
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={successRate}
                                    aria-valuetext={
                                        coverage.total > 0 ? `${successRate}%` : t('moderation.coverageEmpty')
                                    }
                                >
                                    {coverage.total > 0 && (
                                        <div
                                            className="coverage-fill"
                                            style={{ '--coverage': `${successRate}%` } as CSSProperties}
                                        />
                                    )}
                                </div>
                                <p className="coverage-detail">
                                    {t('moderation.coverageDetail', {
                                        completed: formatNumber(coverage.completed),
                                        total: formatNumber(coverage.total),
                                        failed: formatNumber(failedAttempts),
                                    })}
                                </p>
                            </div>
                        </div>
                    </div>
                </section>

                <section className="rule-band moderation-actions" aria-labelledby="actions-title">
                    <SectionHeading
                        index="02"
                        kicker={t('moderation.actionsKicker')}
                        title={t('moderation.actionsTitle')}
                        description={t('moderation.actionsSubtitle')}
                        id="actions-title"
                        aside={<Badge tone="neutral">{tn('moderation.actionsCount', actions.items.length)}</Badge>}
                    />
                    {visibleActions.length > 0 && <ul className="ledger">{visibleActions.map(renderAction)}</ul>}
                    {remainingActions.length > 0 && (
                        <details className="disclosure">
                            <summary>{tn('moderation.actionsShowAll', actions.items.length)}</summary>
                            <ul className="ledger">{remainingActions.map(renderAction)}</ul>
                        </details>
                    )}
                    {actions.items.length === 0 && !actionsError && (
                        <EmptyState
                            compact
                            icon={Shield}
                            title={t('moderation.actionsEmptyTitle')}
                            body={t('moderation.actionsEmptyBody')}
                        />
                    )}
                    <p className="data-note">
                        <Shield size={13} aria-hidden />
                        <span>{t('moderation.auditNote')}</span>
                    </p>
                </section>

                <section className="rule-band moderation-verdicts" aria-labelledby="verdict-title">
                    <SectionHeading
                        index="03"
                        kicker={t('moderation.verdictKicker')}
                        title={t('moderation.verdictTitle')}
                        id="verdict-title"
                    />
                    <FilterTabs
                        value={statusFilter}
                        onChange={selectStatus}
                        label={t('moderation.filterAria')}
                        options={filters}
                    />
                    {feed.refreshAvailable && (
                        <RefreshBanner
                            message={t('moderation.newVerdicts')}
                            label={t('common.refresh')}
                            disabled={feed.loading}
                            onRefresh={() => feed.reload(feed.appliedFilter)}
                        />
                    )}
                    {(cardError || summaryError || actionsError) && (
                        <ErrorBanner
                            message={cardError || summaryError || actionsError}
                            retryLabel={t('common.retry')}
                            disabled={false}
                            onRetry={() => {
                                setCardError('');
                                setSummaryError('');
                                setActionsError('');
                                cardSync.retry();
                                summaryLoader.runNow();
                                actionsLoader.runNow();
                            }}
                        />
                    )}
                    {feed.error && (
                        <ErrorBanner
                            message={`${feed.error}${
                                feed.appliedFilter !== statusFilter ? t('messages.staleResults') : ''
                            }`}
                            retryLabel={t('common.retry')}
                            disabled={feed.loading}
                            onRetry={feed.retryFailed}
                        />
                    )}
                    <div className="data-note">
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
                    <div className="record-list" aria-busy={feed.loading}>
                        {feed.items.map((verdict, index) => {
                            const badge = verdictBadge(t, verdict.status, verdict.action, verdict.ai_status);
                            return (
                                <article key={verdict.message_id} className="record-row">
                                    <div className="record-gutter">
                                        <RecordAvatar name={verdict.username} index={index} />
                                    </div>
                                    <div className="record-main">
                                        <div className="record-topline">
                                            <div className="record-topline-main">
                                                <span className="record-author">{verdict.username}</span>
                                                <time
                                                    className="record-meta"
                                                    dateTime={new Date(verdict.created_at).toISOString()}
                                                >
                                                    {formatDateTime(verdict.created_at)}
                                                </time>
                                            </div>
                                            <Badge tone={badge.tone} dot>
                                                {badge.label}
                                            </Badge>
                                        </div>
                                        <p className="record-body">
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
                                        <div className="record-footer">
                                            <span className="record-id">
                                                {t('messages.messageId', { id: verdict.message_id })}
                                            </span>
                                        </div>
                                    </div>
                                    <aside className="record-receipt">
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
                                    </aside>
                                </article>
                            );
                        })}
                        {feed.items.length === 0 && !feed.loading && !feed.error && (
                            <EmptyState
                                icon={ShieldCheck}
                                title={
                                    feed.appliedFilter ? t('moderation.emptyFilteredTitle') : t('moderation.emptyTitle')
                                }
                                body={
                                    feed.appliedFilter ? t('moderation.emptyFilteredBody') : t('moderation.emptyBody')
                                }
                            />
                        )}
                    </div>
                    <div className="pagination-footer">
                        <span role="status" aria-live="polite">
                            {feed.loading ? t('moderation.updating') : tn('moderation.loaded', feed.items.length)}
                        </span>
                        {feed.nextCursor ? (
                            <Button
                                variant="quiet"
                                size="sm"
                                leftIcon={ArrowDown}
                                disabled={feed.loading}
                                onClick={feed.loadMore}
                            >
                                {t('moderation.loadOlder')}
                            </Button>
                        ) : (
                            <span>{t('moderation.endOfLog')}</span>
                        )}
                    </div>
                </section>
            </div>
        </>
    );
}
