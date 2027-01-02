import { Head } from '@inertiajs/react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
    Activity,
    ArrowDown,
    Check,
    Clock3,
    ListFilter,
    RefreshCw,
    Shield,
    ShieldAlert,
    ShieldCheck,
    TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ListSkeleton, LoadingStatus, Spinner } from '@/components/Loading';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { type MessageExtrasData, MessageExtras } from '@/components/MessageExtras';
import {
    EmptyState,
    ErrorBanner,
    PageHeading,
    PanelHeading,
    RecordAvatar,
    RefreshBanner,
    StatCard,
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

gsap.registerPlugin(useGSAP, ScrollTrigger);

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
    const pageRef = useRef<HTMLDivElement>(null);
    const verdictSnapshots = useRef(new Map<string, string>());
    const actionSnapshots = useRef(new Map<string, string>());
    const previousQueue = useRef(queue);
    const previousCoverage = useRef<number | null>(null);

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

    useGSAP(
        () => {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const root = pageRef.current;
            if (!root) return;
            const newRows: HTMLElement[] = [];
            const changedRows: HTMLElement[] = [];
            const verdictById = new Map(feed.items.map((item) => [item.message_id, item]));
            root.querySelectorAll<HTMLElement>('.record-row[data-motion-key]').forEach((row) => {
                const id = row.dataset.motionKey;
                const item = id ? verdictById.get(id) : undefined;
                if (!id || !item) return;
                const signature = [
                    item.status,
                    item.ai_status,
                    item.action,
                    item.reason,
                    item.analysis,
                    item.confidence,
                    item.categories.join(','),
                ].join('|');
                const previous = verdictSnapshots.current.get(id);
                if (previous === undefined) newRows.push(row);
                else if (previous !== signature) changedRows.push(row);
                verdictSnapshots.current.set(id, signature);
            });
            const actionById = new Map(actions.items.map((item) => [item.id, item]));
            root.querySelectorAll<HTMLElement>('.action-row[data-motion-key]').forEach((row) => {
                const id = row.dataset.motionKey;
                const item = id ? actionById.get(id) : undefined;
                if (!id || !item) return;
                const signature = [item.status, item.executed_at, item.error].join('|');
                const previous = actionSnapshots.current.get(id);
                if (previous === undefined) newRows.push(row);
                else if (previous !== signature) changedRows.push(row);
                actionSnapshots.current.set(id, signature);
            });
            if (newRows.length) {
                gsap.from(newRows, {
                    x: 24,
                    y: 11,
                    rotationY: -4,
                    transformPerspective: 850,
                    autoAlpha: 0,
                    duration: 0.52,
                    stagger: 0.04,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                });
            }
            changedRows.forEach((row) => {
                gsap.fromTo(
                    row,
                    { x: -5, backgroundColor: 'rgba(184,226,199,0.54)' },
                    {
                        x: 0,
                        backgroundColor: '',
                        duration: 0.78,
                        ease: 'power2.out',
                        clearProps: 'transform,backgroundColor',
                    },
                );
            });
        },
        { scope: pageRef, dependencies: [feed.items, actions.items] },
    );

    function refreshAll() {
        summaryLoader.runNow();
        actionsLoader.runNow();
        feed.reload(statusRef.current);
    }

    const refreshing = feed.loading || summaryLoader.loading || actionsLoader.loading || cardSync.loading;

    const stations = [
        {
            label: t('moderation.stationPending'),
            value: queue.pending,
            tone: 'muted',
            description: t('moderation.stationPendingNote'),
        },
        {
            label: t('moderation.stationClaimed'),
            value: queue.claimed,
            tone: 'good',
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
            tone: 'good',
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

    useEffect(() => {
        const root = pageRef.current;
        const previous = previousQueue.current;
        previousQueue.current = queue;
        if (
            !root ||
            (previous.pending === queue.pending &&
                previous.claimed === queue.claimed &&
                previous.retryWait === queue.retryWait &&
                previous.dead === queue.dead &&
                previous.analyzed === queue.analyzed)
        )
            return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const values = [queue.pending, queue.claimed, queue.retryWait, queue.dead, queue.analyzed];
        const tweens: gsap.core.Tween[] = [];
        root.querySelectorAll<HTMLElement>('.queue-number').forEach((node, index) => {
            const current = Number(node.textContent?.replace(/\D/g, '') ?? 0);
            const counter = { value: Number.isFinite(current) ? current : 0 };
            const target = values[index] ?? 0;
            tweens.push(
                gsap.to(counter, {
                    value: target,
                    duration: 0.82,
                    ease: 'power2.out',
                    onUpdate: () => {
                        node.textContent = formatNumber(Math.round(counter.value));
                    },
                }),
            );
            tweens.push(
                gsap.fromTo(
                    node,
                    { color: '#3df2b2', scale: 1.06 },
                    {
                        color: gsap.getProperty(node, 'color'),
                        scale: 1,
                        duration: 0.92,
                        ease: 'power2.out',
                        clearProps: 'color,transform',
                    },
                ),
            );
        });
        return () => tweens.forEach((tween) => tween.kill());
    }, [queue.pending, queue.claimed, queue.retryWait, queue.dead, queue.analyzed, formatNumber]);

    useEffect(() => {
        const previous = previousCoverage.current;
        previousCoverage.current = successRate;
        if (
            previous === null ||
            previous === successRate ||
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
        )
            return;
        const fill = pageRef.current?.querySelector<HTMLElement>('.coverage-fill');
        if (!fill || successRate <= 0) return;
        const tween = gsap.fromTo(
            fill,
            { scaleX: previous / successRate, transformOrigin: 'left' },
            { scaleX: 1, duration: 1, ease: 'power3.inOut', clearProps: 'transform' },
        );
        return () => {
            tween.kill();
        };
    }, [successRate]);

    useEffect(() => {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const activeTab = pageRef.current?.querySelector<HTMLElement>('.filter-tabs button[aria-pressed="true"]');
        if (!activeTab) return;
        const tween = gsap.fromTo(
            activeTab,
            { scale: 0.96, y: 2 },
            { scale: 1, y: 0, duration: 0.36, ease: 'back.out(2)', clearProps: 'transform' },
        );
        return () => {
            tween.kill();
        };
    }, [statusFilter]);

    return (
        <>
            <Head title={t('moderation.title')} />
            <div className="page-stack moderation-page" ref={pageRef}>
                <PageHeading
                    eyebrow={t('moderation.eyebrow')}
                    title={t('moderation.heading')}
                    intro={t('moderation.intro')}
                    actions={
                        <button
                            type="button"
                            className="button button-quiet"
                            disabled={refreshing}
                            aria-busy={refreshing}
                            onClick={refreshAll}
                        >
                            {refreshing ? <Spinner /> : <RefreshCw size={15} />}
                            {t('common.refresh')}
                        </button>
                    }
                />
                {summaryLoader.loading && <LoadingStatus />}
                <div className="stats-grid" aria-busy={summaryLoader.loading}>
                    <StatCard
                        label={t('moderation.statTotal')}
                        value={formatNumber(stats.total)}
                        note={t('moderation.statTotalNote')}
                        icon={Shield}
                    />
                    <StatCard
                        label={t('moderation.statClean')}
                        value={formatNumber(stats.clean)}
                        note={t('moderation.statCleanNote')}
                        icon={ShieldCheck}
                        tone="good"
                    />
                    <StatCard
                        label={t('moderation.statDeleted')}
                        value={formatNumber(stats.deleted)}
                        note={t('moderation.statDeletedNote')}
                        icon={ShieldAlert}
                        tone="danger"
                    />
                    <StatCard
                        label={t('moderation.statError')}
                        value={formatNumber(stats.error)}
                        note={t('moderation.statErrorNote')}
                        icon={TriangleAlert}
                        tone="error"
                    />
                </div>

                <section className="panel queue-panel" aria-labelledby="pipeline-title">
                    <PanelHeading
                        id="pipeline-title"
                        kicker={t('moderation.queueKicker')}
                        title={t('moderation.queueTitle')}
                        aside={
                            <span className="badge badge-neutral">
                                <Activity size={13} />
                                {t('moderation.queueBadge')}
                            </span>
                        }
                    />
                    <div className="queue-stations">
                        {stations.map((station) => (
                            <div key={station.label} className="queue-station">
                                <div className="record-meta">
                                    <span className={`status-dot status-${station.tone}`} />
                                    {station.label}
                                </div>
                                <strong className="queue-number">{formatNumber(station.value)}</strong>
                                <p className="queue-station-description">{station.description}</p>
                            </div>
                        ))}
                    </div>
                    <div className="queue-coverage">
                        <div className="coverage-heading">
                            <div>
                                <strong>{t('moderation.coverageTitle')}</strong>
                                <span>{t('moderation.coverageNote')}</span>
                            </div>
                            <strong>{coverage.total > 0 ? `${successRate}%` : '—'}</strong>
                        </div>
                        <div
                            className="coverage-track"
                            role="meter"
                            aria-label={t('moderation.coverageAria')}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={successRate}
                            aria-valuetext={coverage.total > 0 ? `${successRate}%` : t('moderation.coverageEmpty')}
                        >
                            <div className="coverage-fill" style={{ width: `${successRate}%` }} />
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

                <div className="moderation-columns">
                    <section className="panel" aria-labelledby="verdict-title">
                        <PanelHeading
                            id="verdict-title"
                            kicker={t('moderation.verdictKicker')}
                            title={t('moderation.verdictTitle')}
                            aside={<ListFilter size={17} className="record-meta" />}
                        />
                        <div className="filter-tabs" role="group" aria-label={t('moderation.filterAria')}>
                            {filters.map((filter) => (
                                <button
                                    key={filter.value || 'all'}
                                    type="button"
                                    aria-pressed={statusFilter === filter.value}
                                    onClick={() => {
                                        statusRef.current = filter.value;
                                        setStatusFilter(filter.value);
                                        feed.reload(filter.value);
                                    }}
                                >
                                    {filter.label}
                                    <span>{formatNumber(filter.count)}</span>
                                </button>
                            ))}
                        </div>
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
                                disabled={summaryLoader.loading || actionsLoader.loading || cardSync.loading}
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
                        {(feed.loading || cardSync.loading) && <LoadingStatus label={t('moderation.updating')} />}
                        <div className="record-list" aria-busy={feed.loading}>
                            {feed.loading && feed.items.length === 0 && <ListSkeleton />}
                            {feed.items.map((verdict, index) => {
                                const badge = verdictBadge(t, verdict.status, verdict.action, verdict.ai_status);
                                return (
                                    <article
                                        key={verdict.message_id}
                                        className="record-row"
                                        data-motion-key={verdict.message_id}
                                    >
                                        <RecordAvatar name={verdict.username} index={index} />
                                        <div className="record-content">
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
                                                <span className={`badge badge-${badge.tone}`}>
                                                    <span
                                                        className={`status-dot status-${badge.tone === 'neutral' ? 'muted' : badge.tone}`}
                                                    />
                                                    {badge.label}
                                                </span>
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
                                        </div>
                                    </article>
                                );
                            })}
                            {feed.items.length === 0 && !feed.loading && !feed.error && (
                                <EmptyState
                                    icon={ShieldCheck}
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
                                    aria-busy={feed.loadingMore}
                                    onClick={feed.loadMore}
                                >
                                    {feed.loadingMore ? <Spinner size={14} /> : <ArrowDown size={14} />}
                                    {feed.loadingMore ? t('common.loading') : t('moderation.loadOlder')}
                                </button>
                            ) : (
                                <span className="record-meta">{!feed.loading && t('moderation.endOfLog')}</span>
                            )}
                        </div>
                    </section>

                    <aside className="panel" aria-labelledby="actions-title">
                        <PanelHeading
                            id="actions-title"
                            kicker={t('moderation.actionsKicker')}
                            title={t('moderation.actionsTitle')}
                            subtitle={t('moderation.actionsSubtitle')}
                        />
                        {actionsLoader.loading && <LoadingStatus />}
                        <div className="action-list" aria-busy={actionsLoader.loading}>
                            {actions.items.map((action) => {
                                const presentation = actionStatusBadge(t, action.status);
                                return (
                                    <article key={action.id} className="action-row" data-motion-key={action.id}>
                                        <span className="action-icon">
                                            {presentation.tone === 'good' ? (
                                                <Check size={15} />
                                            ) : presentation.tone === 'danger' ? (
                                                <TriangleAlert size={15} />
                                            ) : (
                                                <Clock3 size={15} />
                                            )}
                                        </span>
                                        <div className="action-copy">
                                            <strong>{actionLabel(t, action.action_type)}</strong>
                                            <span className={`badge badge-${presentation.tone}`}>
                                                <span
                                                    className={`status-dot status-${presentation.tone === 'neutral' ? 'muted' : presentation.tone}`}
                                                />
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
                                                <span className="record-id">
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
                            {actions.items.length === 0 && !actionsError && !actionsLoader.loading && (
                                <EmptyState
                                    compact
                                    icon={Shield}
                                    title={t('moderation.actionsEmptyTitle')}
                                    body={t('moderation.actionsEmptyBody')}
                                />
                            )}
                        </div>
                        <div className="audit-note">
                            <Shield size={14} />
                            <span>{t('moderation.auditNote')}</span>
                        </div>
                    </aside>
                </div>
            </div>
        </>
    );
}
