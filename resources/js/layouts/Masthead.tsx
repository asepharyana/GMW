import { Link, usePage } from '@inertiajs/react';
import { useEffect, useRef, useState } from 'react';
import { FolioMark } from '@/components/ui/identity';
import { ThemeSwitch } from '@/components/ui/controls';
import { LocaleForm } from '@/components/ui/controls';
import { activeNavItem, navItems } from '@/lib/navigation';
import { useI18n } from '@/lib/i18n/provider';

interface MastheadProps {
    activePath: string;
}

/** Top masthead band: 48px, solid surface, no blur. */
export function Masthead({ activePath }: MastheadProps) {
    const { t, locale } = useI18n();
    const { csrfToken } = usePage<{ csrfToken?: string }>().props;
    const [scrollDir, setScrollDir] = useState<'up' | 'down' | null>(null);
    const lastY = useRef(0);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        let ticking = false;
        function onScroll() {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(() => {
                const y = window.scrollY;
                setScrollDir(y > lastY.current ? 'down' : 'up');
                lastY.current = y;
                ticking = false;
            });
        }
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => window.removeEventListener('scroll', onScroll);
    }, []);

    const hidden = scrollDir === 'down';
    const active = activeNavItem(activePath);

    return (
        <header className="masthead" style={{ transform: hidden ? 'translateY(-100%)' : 'translateY(0)' }}>
            <div className="masthead-inner">
                <div className="masthead-left">
                    <Link
                        href="/dashboard"
                        className="masthead-wordmark"
                        onClick={() => {}}
                        aria-label={t('common.brandHome')}
                    >
                        <FolioMark size={32} />
                        <span className="masthead-folio">GMW — Guild Moderation Watcher</span>
                    </Link>
                </div>

                <nav className="masthead-chapter-index" aria-label={t('common.primaryNavigation')}>
                    {navItems.map((item) => {
                        const isActive = active?.href === item.href;
                        return (
                            <Link
                                key={item.href}
                                href={item.href}
                                className={`chapter-link ${isActive ? 'chapter-link-active' : ''}`}
                                aria-current={isActive ? 'page' : undefined}
                            >
                                {String(item.order).padStart(2, '0')}
                            </Link>
                        );
                    })}
                </nav>

                <div className="masthead-right">
                    <ThemeSwitch />
                    <LocaleForm locale={locale} csrfToken={csrfToken} />
                    <button
                        type="button"
                        className="icon-button conduit-trigger"
                        aria-label={t('assistant.trigger')}
                        aria-controls="gmw-conduit"
                    >
                        <span className="visually-hidden">{t('assistant.trigger')}</span>
                        <svg
                            width="20"
                            height="20"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.25"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                        >
                            <path d="M12 2a10 10 0 1 0 10 10A10.011 10.011 0 0 0 12 2z" />
                            <path d="m9 12 2 2 4-4" />
                        </svg>
                    </button>
                </div>
            </div>
        </header>
    );
}
