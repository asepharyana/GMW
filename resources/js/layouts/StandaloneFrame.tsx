import { Link, usePage } from '@inertiajs/react';
import type { ReactNode } from 'react';
import { BrandMark } from '@/components/BrandMark';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useI18n } from '@/lib/i18n/provider';

/** Slim top bar and footer for the standalone Welcome and Error pages. */
export function StandaloneFrame({ children }: { children: ReactNode }) {
    const { t, locale } = useI18n();
    const { url, props } = usePage<{ csrfToken?: string }>();

    return (
        <div className="standalone-shell">
            <div className="ground" aria-hidden="true">
                <div className="ground-grid" />
                <div className="ground-bloom" />
            </div>
            <a className="skip-link" href="#main-content">
                {t('common.skipToContent')}
            </a>
            <header className="standalone-bar">
                <Link href="/dashboard" className="brand-lockup" aria-label={t('common.brandHome')}>
                    <span className="brand-mark">
                        <BrandMark size={38} />
                    </span>
                    <span>
                        <strong>{t('common.appName')}</strong>
                        <small>{t('common.brandSubtitle')}</small>
                    </span>
                </Link>
                <div className="standalone-actions">
                    <ThemeToggle />
                    <LanguageSwitcher
                        id="gmw-locale-standalone"
                        locale={locale}
                        path={url}
                        csrfToken={props.csrfToken ?? ''}
                    />
                </div>
            </header>
            <main id="main-content" className="standalone-main" tabIndex={-1}>
                {children}
            </main>
            <footer className="standalone-footer">{t('common.footerNote')}</footer>
        </div>
    );
}
