import { ChevronDown, FileSearch, RefreshCw } from 'lucide-react';
import { useEchoPublic } from '@laravel/echo-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useFormatters } from '@/lib/format';
import type { MessageKey } from '@/lib/i18n';
import { useI18n } from '@/lib/i18n/provider';
import { isUnreadable, readableList, readableText } from '@/lib/readable';
import { actionLabel, verdictBadge } from '@/lib/verdicts';

interface AnalysisSummaryProps {
    messageId: string;
    status: string | null;
    reason?: string | null;
    analysis?: string | null;
    confidence?: number | null;
    categories?: string[];
    action?: string | null;
    aiStatus?: string | null;
}

interface Attempt {
    attempt: number;
    outcome: string;
    error: string | null;
    duration_ms: number | null;
    created_at: number;
}

interface EnforcementAction {
    id: string;
    action_type: string;
    reason: string | null;
    status: string;
    error: string | null;
    created_at: number;
    executed_at: number | null;
}

interface ReasoningChainStep {
    message_id: string | null;
    author: string | null;
    relation: string;
    summary: string;
    is_current: boolean;
    created_at: number | null;
    content_excerpt: string | null;
    verdict_status: string | null;
}

interface MessageAnalysis {
    id: string;
    verdict_status: string | null;
    verdict_reason: string | null;
    verdict_analysis: string | null;
    verdict_confidence: number | null;
    verdict_evidence: string[];
    verdict_reasoning_chain?: ReasoningChainStep[];
    verdict_categories: string[];
    verdict_flags: string[];
    verdict_action: string | null;
    verdict_created_at: number | null;
    verdict_model: string | null;
    verdict_duration_ms: number | null;
    verdict_policy_version: string | null;
    ai_status: string;
    attempts: number;
    next_attempt_at: number | null;
    last_error: string | null;
    ai_analyzed_at: number | null;
    deleted_at: number | null;
    analysis_attempts: Attempt[];
    actions: EnforcementAction[];
}

/** The known attempt and action outcomes; anything else is shown with underscores removed. */
const OUTCOMES: Record<string, MessageKey> = {
    success: 'outcome.success',
    llm_error: 'outcome.llm_error',
    parse_error: 'outcome.parse_error',
    abandoned: 'outcome.abandoned',
    duplicate: 'outcome.duplicate',
    executed: 'outcome.executed',
    pending: 'outcome.pending',
    failed: 'outcome.failed',
    skipped: 'outcome.skipped',
};

function outcomeLabel(t: ReturnType<typeof useI18n>['t'], outcome: string): string {
    const key = OUTCOMES[outcome];
    return key ? t(key) : outcome.replaceAll('_', ' ');
}

/**
 * Why a record has no reason yet.
 *
 * The status wins over the AI status: a recorded `error` verdict is a final
 * failure, while a null verdict means the analysis has not produced anything.
 */
function analysisStateKey(status: string | null, aiStatus?: string | null): MessageKey {
    if (status === 'error') return 'analysisState.error';
    if (status) return 'analysisState.noReason';
    switch (aiStatus) {
        case 'pending':
            return 'analysisState.pending';
        case 'claimed':
            return 'analysisState.claimed';
        case 'retry_wait':
            return 'analysisState.retry_wait';
        case 'dead':
            return 'analysisState.dead';
        case 'skipped':
            return 'analysisState.skipped';
        case 'analyzed':
            return 'analysisState.analyzed';
        default:
            return 'analysisState.none';
    }
}

export function AnalysisSummary({
    messageId,
    status,
    reason,
    analysis,
    confidence,
    categories = [],
    action,
    aiStatus,
}: AnalysisSummaryProps) {
    const { t } = useI18n();
    const { formatDateTime, formatNumber } = useFormatters();
    const [open, setOpen] = useState(false);
    const [details, setDetails] = useState<MessageAnalysis | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const requestRef = useRef<AbortController | null>(null);
    const expandedRef = useRef(false);
    const regionId = useId();

    useEffect(() => () => requestRef.current?.abort(), []);

    async function loadDetails() {
        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        setLoading(true);
        setError('');
        try {
            const response = await fetch(`/api/v1/messages/${encodeURIComponent(messageId)}`, {
                signal: controller.signal,
            });
            if (!response.ok)
                throw new Error(response.status === 404 ? t('analysis.notFound') : t('analysis.loadFailed'));
            const data = (await response.json()) as MessageAnalysis;
            if (!controller.signal.aborted) setDetails(data);
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : t('analysis.loadFailedDefault'));
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }

    // An open receipt follows the refreshed record; closed receipts never fetch in the background.
    // biome-ignore lint/correctness/useExhaustiveDependencies: the props are the refresh trigger, not values read here.
    useEffect(() => {
        setDetails(null);
        if (expandedRef.current) void loadDetails();
    }, [messageId, status, reason, analysis, confidence, action, aiStatus]);

    useEchoPublic<{ message_id: string | null }>('gmw', 'moderation_action', (event) => {
        if (expandedRef.current && event.message_id === messageId) void loadDetails();
    });
    useEchoPublic<{ message_id: string }>('gmw', 'message_analyzed', (event) => {
        if (expandedRef.current && event.message_id === messageId) void loadDetails();
    });
    useEchoPublic<{ id: string }>('gmw', 'message_updated', (event) => {
        if (expandedRef.current && event.id === messageId) void loadDetails();
    });
    useEchoPublic<{ id: string }>('gmw', 'message_deleted', (event) => {
        if (expandedRef.current && event.id === messageId) void loadDetails();
    });

    const currentStatus = details ? details.verdict_status : status;
    const currentAiStatus = details ? details.ai_status : aiStatus;
    const rawReason = details ? details.verdict_reason : reason;
    const rawAnalysis = details ? details.verdict_analysis : analysis;
    const recordedReason = readableText(rawReason);
    const recordedAnalysis = readableText(rawAnalysis);
    const reasonEncrypted = !recordedReason && !recordedAnalysis && isUnreadable(rawReason);
    const descriptionEncrypted = !recordedAnalysis && isUnreadable(rawAnalysis);
    const currentConfidence = details ? details.verdict_confidence : confidence;
    const currentCategories = details?.verdict_categories ?? categories;
    const currentAction = details ? details.verdict_action : action;
    const previousDecision = Boolean(
        currentStatus && currentStatus !== 'error' && currentAiStatus && currentAiStatus !== 'analyzed',
    );
    const hasConfidence =
        currentStatus &&
        currentStatus !== 'error' &&
        typeof currentConfidence === 'number' &&
        Number.isFinite(currentConfidence);
    const evidence = readableList(details?.verdict_evidence);
    const evidenceEncrypted = evidence.length === 0 && (details?.verdict_evidence ?? []).some(isUnreadable);
    const rawChain = details?.verdict_reasoning_chain ?? [];
    const chainEncrypted =
        rawChain.length > 0 && rawChain.every((step) => !readableText(step.summary) && isUnreadable(step.summary));
    const attempts = details?.analysis_attempts ?? [];
    const actions = details?.actions ?? [];
    const stateExplanation = t(analysisStateKey(currentStatus, currentAiStatus));

    function toggleDetails() {
        const next = !open;
        expandedRef.current = next;
        setOpen(next);
        if (next) void loadDetails();
    }

    return (
        <section
            className={`analysis-receipt ${currentStatus === 'error' ? 'analysis-receipt-error' : ''}`}
            aria-label={t('analysis.aria')}
        >
            <div className="analysis-reason">
                <div className="analysis-section-label">
                    <FileSearch size={14} />
                    <strong>
                        {previousDecision
                            ? t('analysis.reasonPrevious')
                            : currentStatus
                              ? t('analysis.reasonCurrent')
                              : t('analysis.statusLabel')}
                    </strong>
                    <span className="analysis-source">
                        {recordedReason
                            ? t('analysis.sourceRecorded')
                            : recordedAnalysis
                              ? t('analysis.sourceAnalysis')
                              : reasonEncrypted
                                ? t('analysis.sourceEncrypted')
                                : t('analysis.sourceMissing')}
                    </span>
                </div>
                {previousDecision && (
                    <p className="analysis-previous-note">{t('analysis.previousNote', { state: stateExplanation })}</p>
                )}
                <p>
                    {recordedReason ||
                        recordedAnalysis ||
                        (reasonEncrypted ? t('analysis.reasonEncrypted') : stateExplanation)}
                </p>
            </div>
            <div className="analysis-facts">
                <div>
                    <span>{t('analysis.categories')}</span>
                    <strong>
                        {currentCategories.length
                            ? currentCategories.map((category) => category.replaceAll('_', ' ')).join(', ')
                            : currentStatus === 'clean'
                              ? t('analysis.categoriesNone')
                              : t('analysis.categoriesUnrecorded')}
                    </strong>
                </div>
                <div>
                    <span>
                        {previousDecision ? t('analysis.recommendationPrevious') : t('analysis.recommendation')}
                    </span>
                    <strong>
                        {currentStatus === 'error'
                            ? t('analysis.recommendationInvalid')
                            : currentStatus
                              ? actionLabel(t, currentAction)
                              : t('analysis.recommendationWaiting')}
                    </strong>
                </div>
            </div>
            {hasConfidence && (
                <p className="analysis-confidence">
                    {previousDecision ? t('analysis.confidencePrevious') : t('analysis.confidence')}{' '}
                    <strong>{Math.round(Math.min(1, Math.max(0, currentConfidence)) * 100)}%</strong>{' '}
                    {t('analysis.confidenceNote')}
                </p>
            )}
            <button
                type="button"
                className="analysis-expand"
                aria-expanded={open}
                aria-controls={regionId}
                onClick={toggleDetails}
            >
                <span>{open ? t('analysis.closeDetails') : t('analysis.openDetails')}</span>
                <ChevronDown size={15} className={open ? 'analysis-chevron-open' : ''} />
            </button>
            {open && (
                <div id={regionId} className="analysis-details" aria-busy={loading}>
                    {loading && (
                        <p className="analysis-detail-loading" role="status">
                            <RefreshCw size={13} className="animate-spin" /> {t('analysis.loading')}
                        </p>
                    )}
                    {error && (
                        <div className="analysis-detail-error" role="alert">
                            <p>{error}</p>
                            <button type="button" className="text-button" onClick={() => void loadDetails()}>
                                {t('common.retry')}
                            </button>
                        </div>
                    )}
                    {details && (
                        <>
                            <div className="analysis-detail-section">
                                <h4>{t('analysis.description')}</h4>
                                <p>
                                    {recordedAnalysis ||
                                        (descriptionEncrypted
                                            ? t('analysis.descriptionEncrypted')
                                            : t('analysis.descriptionMissing'))}
                                </p>
                            </div>
                            <div className="analysis-detail-section">
                                <h4>{t('analysis.chain')}</h4>
                                <p className="analysis-detail-note">{t('analysis.chainNote')}</p>
                                {rawChain.length > 0 && !chainEncrypted ? (
                                    <ol className="analysis-chain">
                                        {rawChain.map((step, index) => {
                                            const stepRelation =
                                                readableText(step.relation) ||
                                                t('analysis.chainStep', { index: formatNumber(index + 1) });
                                            const stepSummary = readableText(step.summary);
                                            const excerpt = readableText(step.content_excerpt);
                                            const stepBadge = step.verdict_status
                                                ? verdictBadge(t, step.verdict_status)
                                                : null;
                                            return (
                                                <li
                                                    key={`${step.message_id ?? 'step'}-${index}`}
                                                    className={
                                                        step.is_current
                                                            ? 'analysis-chain-item analysis-chain-current'
                                                            : 'analysis-chain-item'
                                                    }
                                                >
                                                    <div className="analysis-chain-head">
                                                        <strong>{stepRelation}</strong>
                                                        {step.author && (
                                                            <span className="analysis-chain-author">
                                                                @{step.author}
                                                            </span>
                                                        )}
                                                        {step.is_current && (
                                                            <span className="badge badge-neutral">
                                                                {t('analysis.chainCurrent')}
                                                            </span>
                                                        )}
                                                        {stepBadge && (
                                                            <span className={`badge badge-${stepBadge.tone}`}>
                                                                {stepBadge.label}
                                                            </span>
                                                        )}
                                                        {step.created_at ? (
                                                            <small>{formatDateTime(step.created_at)}</small>
                                                        ) : null}
                                                    </div>
                                                    {excerpt && (
                                                        <blockquote className="analysis-chain-quote">
                                                            {excerpt}
                                                        </blockquote>
                                                    )}
                                                    <p>
                                                        {stepSummary ||
                                                            (isUnreadable(step.summary)
                                                                ? t('common.encryptedText')
                                                                : '')}
                                                    </p>
                                                </li>
                                            );
                                        })}
                                    </ol>
                                ) : (
                                    <p>{chainEncrypted ? t('analysis.chainEncrypted') : t('analysis.chainEmpty')}</p>
                                )}
                            </div>
                            <div className="analysis-detail-section">
                                <h4>{t('analysis.evidence')}</h4>
                                {evidence.length > 0 ? (
                                    <ul className="analysis-evidence">
                                        {evidence.map((item, index) => (
                                            <li key={`${index}-${item}`}>
                                                <blockquote>{item}</blockquote>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p>
                                        {evidenceEncrypted
                                            ? t('analysis.evidenceEncrypted')
                                            : t('analysis.evidenceNone')}
                                    </p>
                                )}
                            </div>
                            <div className="analysis-detail-section">
                                <h4>{t('analysis.actions')}</h4>
                                <p className="analysis-detail-note">{t('analysis.actionsNote')}</p>
                                {actions.length > 0 ? (
                                    <ol className="analysis-history">
                                        {actions.map((item) => (
                                            <li key={item.id}>
                                                <div className="analysis-history-title">
                                                    <strong>{actionLabel(t, item.action_type)}</strong>
                                                    <span
                                                        className={`badge ${item.status === 'executed' ? 'badge-good' : item.status === 'failed' ? 'badge-danger' : 'badge-neutral'}`}
                                                    >
                                                        {outcomeLabel(t, item.status)}
                                                    </span>
                                                </div>
                                                <p>
                                                    <b>{t('analysis.actionReason')}</b>{' '}
                                                    {readableText(item.reason) ||
                                                        (isUnreadable(item.reason)
                                                            ? t('common.encryptedText')
                                                            : t('analysis.actionReasonMissing'))}
                                                </p>
                                                {item.error && (
                                                    <p className="analysis-error-text">
                                                        {t('analysis.problem', { error: item.error })}
                                                    </p>
                                                )}
                                                <small>
                                                    {t('analysis.recordedAt', {
                                                        time: formatDateTime(item.created_at),
                                                    })}
                                                    {item.executed_at
                                                        ? t('analysis.executedAt', {
                                                              time: formatDateTime(item.executed_at),
                                                          })
                                                        : t('analysis.executionNotRecorded')}
                                                </small>
                                            </li>
                                        ))}
                                    </ol>
                                ) : (
                                    <p>
                                        {t('analysis.actionsNone')}
                                        {details.deleted_at ? t('analysis.actionsDeleted') : ''}
                                    </p>
                                )}
                            </div>
                            <div className="analysis-detail-section">
                                <h4>{t('analysis.attempts')}</h4>
                                {details.last_error && (
                                    <p className="analysis-error-text">
                                        {t('analysis.lastError', { error: details.last_error })}
                                    </p>
                                )}
                                {attempts.length > 0 ? (
                                    <ol className="analysis-history">
                                        {attempts.map((attempt, index) => (
                                            <li key={`${attempt.attempt}-${attempt.created_at}-${index}`}>
                                                <div className="analysis-history-title">
                                                    <strong>
                                                        {t('analysis.attemptNumber', {
                                                            count: formatNumber(attempt.attempt),
                                                        })}
                                                    </strong>
                                                    <span>{outcomeLabel(t, attempt.outcome)}</span>
                                                </div>
                                                {attempt.error && <p>{attempt.error}</p>}
                                                <small>
                                                    {formatDateTime(attempt.created_at)}
                                                    {attempt.duration_ms != null
                                                        ? ` · ${formatNumber(attempt.duration_ms)} ms`
                                                        : ''}
                                                </small>
                                            </li>
                                        ))}
                                    </ol>
                                ) : (
                                    <p>{t('analysis.attemptsNone')}</p>
                                )}
                                {details.next_attempt_at &&
                                (details.ai_status === 'retry_wait' ||
                                    details.ai_status === 'pending' ||
                                    details.ai_status === 'dead') ? (
                                    <p className="analysis-detail-note">
                                        {t('analysis.schedule', { time: formatDateTime(details.next_attempt_at) })}
                                    </p>
                                ) : null}
                                <p className="analysis-detail-note">{t('analysis.attemptsLimit')}</p>
                            </div>
                            <details className="analysis-metadata">
                                <summary>{t('analysis.metadata')}</summary>
                                <dl>
                                    <div>
                                        <dt>{t('analysis.metadataId')}</dt>
                                        <dd>{messageId}</dd>
                                    </div>
                                    <div>
                                        <dt>{t('analysis.metadataDecided')}</dt>
                                        <dd>{formatDateTime(details.verdict_created_at)}</dd>
                                    </div>
                                    <div>
                                        <dt>{t('analysis.metadataModel')}</dt>
                                        <dd>{details.verdict_model || t('analysis.unrecorded')}</dd>
                                    </div>
                                    <div>
                                        <dt>{t('analysis.metadataDuration')}</dt>
                                        <dd>
                                            {details.verdict_duration_ms != null
                                                ? `${formatNumber(details.verdict_duration_ms)} ms`
                                                : t('analysis.unrecorded')}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{t('analysis.metadataPolicy')}</dt>
                                        <dd>{details.verdict_policy_version || t('analysis.unrecorded')}</dd>
                                    </div>
                                    <div>
                                        <dt>{t('analysis.metadataFlags')}</dt>
                                        <dd>{details.verdict_flags?.join(', ') || t('analysis.noFlags')}</dd>
                                    </div>
                                    <div>
                                        <dt>{t('analysis.metadataAttempts')}</dt>
                                        <dd>
                                            {details.attempts != null
                                                ? formatNumber(details.attempts)
                                                : t('analysis.unrecorded')}
                                        </dd>
                                    </div>
                                </dl>
                            </details>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
