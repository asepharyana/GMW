import { Link } from '@inertiajs/react';
import { Close } from '@/icons';
import { FolioMark } from '@/components/ui/identity';
import { useI18n } from '@/lib/i18n/provider';

export default function ErrorPage({ error }: { error?: { status?: number } }) {
    const { t } = useI18n();
    const status = error?.status ?? 500;
    const missing = status === 404;
    return (
        <div className="error-page">
            <Link href="/dashboard" className="error-brand" aria-label="GMW overview">
                <span className="error-brand-mark" aria-hidden="true">
                    <FolioMark size={32} />
                </span>
                <strong>GMW</strong>
            </Link>
            <div className="error-folio">
                <div className="error-folio-number">
                    <span className="ui-folio">Folio {status}</span>
                    <Close size={16} aria-label="Close" />
                </div>
                <div className="error-eyebrow">{t('error.eyebrow')}</div>
                <h1 className="error-title">{missing ? t('error.notFoundTitle') : t('error.unavailableTitle')}</h1>
                <p className="error-body">{missing ? t('error.notFoundBody') : t('error.unavailableBody')}</p>
                <Link href="/dashboard" className="button button-primary">
                    <Close size={15} aria-hidden="true" /> {t('error.back')}
                </Link>
            </div>
        </div>
    );
}
