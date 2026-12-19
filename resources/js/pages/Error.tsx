import { Head, Link } from '@inertiajs/react';
import { ArrowLeft } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { useI18n } from '@/lib/i18n/provider';

export default function ErrorPage({ status }: { status: number }) {
    const { t } = useI18n();
    const missing = status === 404;
    return (
        <main className="error-page">
            <Head title={`${status} · GMW`} />
            <Link href="/dashboard" className="error-brand">
                <span className="error-brand-mark">
                    <BrandMark size={32} />
                </span>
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
