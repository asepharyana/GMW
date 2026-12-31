import { Link } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { useState } from 'react';
import { useI18n } from '@/lib/i18n/provider';
import { activeNavItem, navItems } from '@/lib/navigation';
interface MarginNavProps {
    activePath: string;
}

interface QueueStatusPayload {
    pending: number;
    claimed: number;
    retry_wait: number;
    dead: number;
    timestamp: number;
}

/** Left folio margin column, desktop only. Fixed 16rem, --surface, right hairline. */
export function MarginNav({ activePath }: MarginNavProps) {
    const { t, tn } = useI18n();
    const active = activeNavItem(activePath);
    const [queue, setQueue] = useState<QueueStatusPayload | null>(null);

    useEchoPublic<QueueStatusPayload>('gmw', 'analysis_queue_status', setQueue);

    // Derive the pipeline label from the live queue, same contract as Shell.
    const pipeline = (() => {
        if (!queue) return { label: t('pipeline.waiting'), tone: 'muted' as const };
        if (queue.dead > 0) return { label: tn('pipeline.recovery', queue.dead), tone: 'danger' as const };
        if (queue.pending + queue.claimed > 0) return { label: t('pipeline.analyzing'), tone: 'warn' as const };
        if (queue.retry_wait > 0) return { label: tn('pipeline.retrying', queue.retry_wait), tone: 'warn' as const };
        return { label: t('pipeline.healthy'), tone: 'ok' as const };
    })();

    return (
        <aside className="folio-margin" aria-label={t('common.workspaceNavigation')}>
            <div className="folio-chapters">
                <h2 className="folio-heading">{t('common.workspace')}</h2>
                <nav aria-label={t('common.primaryNavigation')}>
                    {navItems.map((item) => {
                        const isActive = active?.href === item.href;
                        return (
                            <Link
                                key={item.href}
                                href={item.href}
                                className={`chapter-nav-link ${isActive ? 'chapter-nav-link-active' : ''}`}
                                aria-current={isActive ? 'page' : undefined}
                            >
                                <span className="chapter-folio">{String(item.order).padStart(2, '0')}</span>
                                <span className="chapter-title">{t(item.labelKey)}</span>
                                {isActive && <span className="chapter-active-block" aria-hidden="true" />}
                            </Link>
                        );
                    })}
                </nav>
            </div>

            <div className="folio-divider" />

            <div className="folio-micro-status">
                <h3 className="folio-subheading">Pipeline</h3>
                <div className="folio-status-row">
                    <span className={`folio-status-dot ${pipeline.tone}`} aria-hidden="true" />
                    <span className="folio-status-label">{pipeline.label}</span>
                </div>
            </div>

            <div className="folio-divider" />

            <div className="folio-version">
                <h3 className="folio-subheading">Version</h3>
                <div className="folio-version-line">v1.29.2</div>
            </div>
        </aside>
    );
}
