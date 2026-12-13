import { Head, router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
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
import { useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import {
    EmptyState,
    ErrorBanner,
    PageHeading,
    PanelHeading,
    RecordAvatar,
    RefreshBanner,
    StatCard,
} from '@/components/ui';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';
import { type CursorPage, useCursorFeed } from '@/lib/use-cursor-feed';
import { useDebouncedCallback } from '@/lib/use-debounced-callback';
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

export default function Moderation({ stats, queue, coverage, verdicts, actions }: ModerationProps) {
    const { t, tn } = useI18n();
    const { formatNumber, formatDateTime } = useFormatters();
    const [statusFilter, setStatusFilter] = useState('');
    const statusRef = useRef('');

    const feed = useCursorFeed<VerdictItem, string, CursorPage<VerdictItem>>({
        initialItems: verdicts.items,
        initialCursor: verdicts.nextCursor,
        initialFilter: '',
        keyOf: (item) => item.message_id,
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

    function refreshAll() {
        router.reload({ only: ['stats', 'queue', 'coverage', 'actions'] });
        feed.reload(statusRef.current);
    }

    // Coalesce a burst of realtime events into one reload plus one refetch.
    const reloadModeration = useDebouncedCallback(() => {
        router.reload({ only: ['stats', 'queue', 'coverage', 'actions'] });
        feed.refreshFromEvent();
    });
    const reloadModerationStats = useDebouncedCallback(() => {
        router.reload({ only: ['stats', 'queue', 'coverage'] });
        feed.refreshFromEvent();
    });

    useEchoPublic('gmw', 'moderation_action', reloadModeration);
    useEchoPublic('gmw', 'message_analyzed', reloadModerationStats);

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

    return (
        <>
            <Head title={t('moderation.title')} />
            <div className="page-stack">
                <PageHeading
                    eyebrow={t('moderation.eyebrow')}
                    title={t('moderation.heading')}
                    intro={t('moderation.intro')}
                    actions={
                        <button
                            type="button"
                            className="button button-quiet"
                            disabled={feed.loading}
                            onClick={refreshAll}
                        >
                            <RefreshCw size={15} className={feed.loading ? 'animate-spin' : ''} />
                            {t('common.refresh')}
                        </button>
                    }
                />
                <div className="stats-grid">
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
                        <div className="filter-tabs" aria-label={t('moderation.filterAria')}>
                            {filters.map((filter) => (
                                <button
                                    key={filter.value || 'all'}
                                    type="button"
                                    aria-pressed={statusFilter === filter.value}
                                    className={statusFilter === filter.value ? 'active' : ''}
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
                        <div className="record-list" aria-busy={feed.loading}>
                            {feed.items.map((verdict, index) => {
                                const badge = verdictBadge(t, verdict.status, verdict.action, verdict.ai_status);
                                return (
                                    <article key={verdict.message_id} className="record-row">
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
                                                {verdict.content || (
                                                    <span className="record-meta">{t('messages.noText')}</span>
                                                )}
                                            </p>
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
                                            />
                                        </div>
                                    </article>
                                );
                            })}
                            {feed.items.length === 0 && (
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
                            <span>
                                {feed.loading ? t('moderation.updating') : tn('moderation.loaded', feed.items.length)}
                            </span>
                            {feed.nextCursor ? (
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={feed.loading}
                                    onClick={feed.loadMore}
                                >
                                    <ArrowDown size={14} />
                                    {t('moderation.loadOlder')}
                                </button>
                            ) : (
                                <span className="record-meta">{t('moderation.endOfLog')}</span>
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
                        <div className="action-list">
                            {actions.items.map((action) => {
                                const presentation = actionStatusBadge(t, action.status);
                                return (
                                    <article key={action.id} className="action-row">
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
                                                {action.reason?.trim() || t('moderation.actionReasonMissing')}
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
                            {actions.items.length === 0 && (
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
