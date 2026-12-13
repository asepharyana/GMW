import { Head, Link } from '@inertiajs/react';
import { ArrowLeft, Radio } from 'lucide-react';
import { useI18n } from '@/lib/i18n/provider';

export default function ErrorPage({ status }: { status: number }) {
    const { t } = useI18n();
    const missing = status === 404;
    return (
        <main className="error-page">
            <Head title={`${status} · GMW`} />
            <Link href="/dashboard" className="error-brand">
                <Radio size={21} />
                <strong>GMW</strong>
            </Link>
            <div className="error-code">{status}</div>
            <div className="eyebrow">{t('error.eyebrow')}</div>
            <h1>{missing ? t('error.notFoundTitle') : t('error.unavailableTitle')}</h1>
            <p>{missing ? t('error.notFoundBody') : t('error.unavailableBody')}</p>
            <Link href="/dashboard" className="button button-primary">
                <ArrowLeft size={15} /> {t('error.back')}
            </Link>
        </main>
    );
}
