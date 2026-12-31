import { Link, usePage } from '@inertiajs/react';
import { useEffect, useRef } from 'react';
import { FocusScope } from '@/components/a11y/FocusScope';
import { navItems } from '@/lib/navigation';
import { useI18n } from '@/lib/i18n/provider';

interface ChapterDrawerProps {
    isOpen: boolean;
    activePath: string;
    onClose: () => void;
}

/** Mobile chapter drawer inside the masthead. Escape closes + restores focus,
   Tab trap, inert when closed, body scroll lock. */
export function ChapterDrawer({ isOpen, onClose }: ChapterDrawerProps) {
    const { t } = useI18n();
    const { url } = usePage<{ csrfToken?: string }>();
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const drawerRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!isOpen) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const focusable = drawerRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])');
        if (focusable?.length) {
            focusable[0].focus();
        }

        function handleKey(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                onClose();
                triggerRef.current?.focus();
            }
            if (event.key !== 'Tab') return;
            const focusables = drawerRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])');
            if (!focusables?.length) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }

        document.addEventListener('keydown', handleKey);
        return () => {
            document.body.style.overflow = previousOverflow;
            document.removeEventListener('keydown', handleKey);
            triggerRef.current?.focus();
        };
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const routePath = url.split(/[?#]/)[0];

    return (
        <FocusScope containerRef={drawerRef} restoreRef={triggerRef} active={isOpen} onEscape={onClose}>
            <div className="chapter-drawer" ref={drawerRef} aria-label="Chapters">
                <div className="chapter-drawer-header">
                    <h2 className="chapter-drawer-title">Chapters</h2>
                    <button
                        type="button"
                        className="icon-button chapter-close"
                        onClick={onClose}
                        aria-label={t('common.closeNavigation')}
                    >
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
                            <path d="M18 6 6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>
                <nav className="chapter-drawer-nav" aria-label={t('common.primaryNavigation')}>
                    {navItems.map((item) => {
                        const isActive = routePath === item.href;
                        return (
                            <Link
                                key={item.href}
                                href={item.href}
                                className={`drawer-chapter-link ${isActive ? 'drawer-chapter-link-active' : ''}`}
                                aria-current={isActive ? 'page' : undefined}
                                onClick={onClose}
                            >
                                <span className="drawer-chapter-folio">{String(item.order).padStart(2, '0')}</span>
                                <span className="drawer-chapter-title">{t(item.labelKey)}</span>
                                {isActive && <span className="drawer-chapter-active-block" aria-hidden="true" />}
                            </Link>
                        );
                    })}
                </nav>
            </div>
        </FocusScope>
    );
}
