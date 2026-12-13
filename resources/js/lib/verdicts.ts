import type { MessageKey } from '@/lib/i18n';
import type { Translator } from '@/lib/i18n';

/** The statuses an analysis has while its verdict is not yet current. */
const IN_FLIGHT = new Set(['pending', 'claimed', 'retry_wait', 'dead', 'skipped']);

export interface VerdictBadge {
    label: string;
    tone: 'good' | 'danger' | 'error' | 'warn' | 'neutral';
}

/** Whether a verdict belongs to an earlier analysis that has since been re-queued. */
export function isPreviousDecision(status: string | null, aiStatus?: string | null): boolean {
    return Boolean(status && aiStatus && IN_FLIGHT.has(aiStatus));
}

export function verdictTone(status: string | null): VerdictBadge['tone'] {
    if (status === 'deleted') return 'danger';
    if (status === 'clean') return 'good';
    if (status === 'error') return 'error';
    return 'neutral';
}

/**
 * The badge for a verdict, including the "previous decision" prefix.
 *
 * Both the archive and the moderation log rendered their own copy of this map,
 * which drifted apart: one said "Tidak ada pelanggaran" and the other "Tidak
 * ada pelanggaran" with a different prefix rule. One implementation now serves
 * both, so the two pages cannot disagree about the same verdict.
 */
export function verdictBadge(
    t: Translator['t'],
    status: string | null,
    action?: string | null,
    aiStatus?: string | null,
): VerdictBadge {
    const previous = isPreviousDecision(status, aiStatus);
    const tone = previous ? 'neutral' : verdictTone(status);

    const label = (() => {
        if (!status) return t('verdict.pending');
        if (status === 'deleted') return action === 'reset_nickname' ? t('verdict.nickname') : t('verdict.deleted');
        if (status === 'clean') return t('verdict.clean');
        if (status === 'error') return t('verdict.error');
        return t('verdict.unknown', { status });
    })();

    if (!previous) return { label, tone };

    // The previous-decision wording is lowercase and takes a colon prefix.
    const previousLabel = (() => {
        if (status === 'deleted')
            return action === 'reset_nickname' ? t('verdict.previousNickname') : t('verdict.previousDeleted');
        if (status === 'clean') return t('verdict.previousClean');
        if (status === 'error') return t('verdict.previousError');
        return status ?? '';
    })();

    return { label: `${t('verdict.previousPrefix')}${previousLabel}`, tone };
}

/** The label for an AI-recommended or executed action type. */
export function actionLabel(t: Translator['t'], action: string | null | undefined): string {
    if (!action) return t('action.none');
    const key = `action.${action}` as MessageKey;
    if (action === 'clean' || action === 'delete_message' || action === 'reset_nickname') return t(key);
    return action.replaceAll('_', ' ');
}

/** The badge for an enforcement action's execution status. */
export function actionStatusBadge(t: Translator['t'], status: string): VerdictBadge {
    const known: Record<string, VerdictBadge['tone']> = {
        executed: 'good',
        success: 'good',
        failed: 'danger',
        error: 'danger',
        pending: 'neutral',
        planned: 'neutral',
        skipped: 'neutral',
    };
    const tone = known[status] ?? 'neutral';
    const key = `actionStatus.${status}` as MessageKey;
    const label = status in known ? t(key) : status.replaceAll('_', ' ');
    return { label, tone };
}

/** The badge for a verdict on the dashboard's recent-decision strip. */
export function dashboardStatusBadge(t: Translator['t'], status: string): VerdictBadge {
    if (status === 'clean') return { label: t('dashboard.statusClean'), tone: 'good' };
    if (status === 'deleted') return { label: t('dashboard.statusDeleted'), tone: 'danger' };
    if (status === 'error') return { label: t('dashboard.statusError'), tone: 'error' };
    return { label: status, tone: 'neutral' };
}
