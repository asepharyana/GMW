import { router } from '@inertiajs/react';
import { LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n/provider';

export function Spinner({ size = 15 }: { size?: number }) {
    return <LoaderCircle size={size} className="loading-spinner" aria-hidden="true" />;
}

export function LoadingStatus({ label }: { label?: string }) {
    const { t } = useI18n();
    return (
        <div className="loading-status" role="status" aria-live="polite">
            <Spinner />
            <span>{label ?? t('common.updating')}</span>
        </div>
    );
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
    return (
        <div className="loading-skeleton-list" aria-hidden="true">
            {Array.from({ length: rows }, (_, index) => (
                <div className="loading-skeleton-row" key={index}>
                    <span className="loading-skeleton loading-skeleton-avatar" />
                    <div className="loading-skeleton-copy">
                        <span className="loading-skeleton loading-skeleton-title" />
                        <span className="loading-skeleton loading-skeleton-line" />
                        <span className="loading-skeleton loading-skeleton-short" />
                    </div>
                </div>
            ))}
        </div>
    );
}

export function NavigationFeedback() {
    const { t } = useI18n();
    const [loading, setLoading] = useState(false);
    useEffect(() => {
        document.getElementById('app-boot')?.remove();
        let activeVisits = 0;
        const offStart = router.on('start', (event) => {
            if (event.detail.visit.async) return;
            activeVisits += 1;
            setLoading(true);
        });
        const offFinish = router.on('finish', (event) => {
            if (event.detail.visit.async) return;
            activeVisits = Math.max(0, activeVisits - 1);
            setLoading(activeVisits > 0);
        });
        return () => {
            offStart();
            offFinish();
        };
    }, []);
    return loading ? (
        <div className="navigation-feedback">
            <LoadingStatus label={t('common.loadingPage')} />
        </div>
    ) : null;
}
