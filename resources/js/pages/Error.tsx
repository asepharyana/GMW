import { Head } from '@inertiajs/react';
import { ArrowLeft } from 'lucide-react';
import { ButtonLink } from '@/components/ui';
import { useI18n } from '@/lib/i18n/provider';

export default function ErrorPage({ error }: { error?: { status?: number } }) {
    const { t } = useI18n();
    const status = error?.status ?? 500;
    const missing = status === 404;

    return (
        <div className="error-stage page-stack">
            <Head title={t('error.title')} />
            <div className="error-code" role="img" aria-label={t('error.codeAria', { status })}>
                {status}
            </div>
            <h1>{missing ? t('error.notFoundTitle') : t('error.unavailableTitle')}</h1>
            <p className="error-copy">{missing ? t('error.notFoundBody') : t('error.unavailableBody')}</p>
            <div className="error-recovery">
                <ButtonLink href="/dashboard" variant="primary" leftIcon={ArrowLeft}>
                    {t('error.back')}
                </ButtonLink>
            </div>
        </div>
    );
}
