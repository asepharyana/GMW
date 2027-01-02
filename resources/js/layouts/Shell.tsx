import { Link, usePage } from '@inertiajs/react';
import { useConnectionStatus, useEchoPublic } from '@laravel/echo-react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Activity, FileText, LayoutDashboard, Menu, Moon, Radio, Send, Shield, Sun, Trash2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AssistantSprite, BrandMark } from '@/components/BrandMark';
import { Spinner } from '@/components/Loading';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { useI18n } from '@/lib/i18n/provider';
import { activeNavItem, navItems } from '@/lib/navigation';

gsap.registerPlugin(useGSAP, ScrollTrigger);

interface QueueStatusPayload {
    pending: number;
    claimed: number;
    retry_wait: number;
    dead: number;
    timestamp: number;
}

interface ChatMessage {
    id: string;
    userMessage: string;
    botResponse: string;
}

const navIcons = {
    '/dashboard': LayoutDashboard,
    '/messages': FileText,
    '/moderation': Shield,
} as const;

const mobileQuery = '(max-width: 767px)';

const CHAT_USER_KEY = 'gmw-chat-user';
const THEME_KEY = 'gmw-theme';

type Theme = 'dark' | 'light';

/** Read the theme the boot script wrote on <html>, so the toggle starts in sync. */
function initialTheme(): Theme {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/**
 * A stable id for this browser, so the assistant's history is per-visitor
 * instead of one shared `public-reader` conversation that anyone's Clear wipes.
 */
function chatUserId() {
    try {
        const existing = localStorage.getItem(CHAT_USER_KEY);
        if (existing) return existing;
        const id = `visitor-${crypto.randomUUID()}`;
        localStorage.setItem(CHAT_USER_KEY, id);
        return id;
    } catch {
        // Private mode / storage blocked: a per-tab id still beats one global.
        // `crypto.randomUUID` needs a secure context, `getRandomValues` does not,
        // so the fallback still draws from the CSPRNG instead of Math.random.
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
        return `visitor-${Date.now().toString(36)}-${suffix}`;
    }
}

function subscribeMobile(callback: () => void) {
    const media = window.matchMedia(mobileQuery);
    media.addEventListener('change', callback);
    return () => media.removeEventListener('change', callback);
}

function getMobileSnapshot() {
    return window.matchMedia(mobileQuery).matches;
}

function getServerMobileSnapshot() {
    // Keep the off-screen navigation out of focus order until the viewport is known.
    return true;
}

export function Shell({ children }: { children: ReactNode }) {
    const { t, tn, locale } = useI18n();
    const { url, props } = usePage<{ csrfToken?: string }>();
    const routePath = url.split(/[?#]/)[0];
    const active = activeNavItem(routePath);
    const connection = useConnectionStatus();
    const isMobile = useSyncExternalStore(subscribeMobile, getMobileSnapshot, getServerMobileSnapshot);
    const [queue, setQueue] = useState<QueueStatusPayload | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [assistantOpen, setAssistantOpen] = useState(false);
    const [chatInput, setChatInput] = useState('');
    const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
    const [chatBusy, setChatBusy] = useState<'history' | 'send' | 'clear' | null>(null);
    const [chatError, setChatError] = useState('');
    const [theme, setTheme] = useState<Theme>(initialTheme);
    const railRef = useRef<HTMLElement>(null);
    const mainRef = useRef<HTMLElement>(null);
    const menuTriggerRef = useRef<HTMLButtonElement>(null);
    const assistantInputRef = useRef<HTMLInputElement>(null);
    const assistantTriggerRef = useRef<HTMLButtonElement | null>(null);
    const transcriptEndRef = useRef<HTMLDivElement>(null);
    const historyLoadedRef = useRef(false);
    const busyRef = useRef(false);
    const requestRef = useRef<AbortController | null>(null);

    useGSAP(
        () => {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

            const stack = mainRef.current?.querySelector<HTMLElement>('.page-stack:not(.dashboard-page)');
            if (!stack) return;

            const visible: Element[] = [];
            const belowFold: Element[] = [];
            for (const section of Array.from(stack.children)) {
                const bounds = section.getBoundingClientRect();
                if (bounds.bottom > 0 && bounds.top < window.innerHeight * 0.9) visible.push(section);
                else if (bounds.top >= window.innerHeight * 0.9) belowFold.push(section);
            }

            if (visible.length) {
                gsap.from(visible, {
                    y: 16,
                    autoAlpha: 0,
                    duration: 0.5,
                    stagger: 0.075,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                });
            }

            stack.querySelectorAll<HTMLElement>('.stat-value').forEach((node, index) => {
                const target = Number(node.textContent?.replace(/\D/g, '') ?? 0);
                if (!Number.isFinite(target)) return;
                const counter = { value: 0 };
                gsap.to(counter, {
                    value: target,
                    duration: 1.05,
                    delay: 0.16 + index * 0.07,
                    ease: 'power2.out',
                    onUpdate: () => {
                        node.textContent = new Intl.NumberFormat(document.documentElement.lang || 'id').format(
                            Math.round(counter.value),
                        );
                    },
                });
            });

            const navIcon = mainRef.current
                ?.closest('.app-shell')
                ?.querySelector<HTMLElement>('.nav-link-active .nav-icon');
            if (navIcon) {
                gsap.fromTo(
                    navIcon,
                    { scale: 0.55, rotation: -24, autoAlpha: 0 },
                    { scale: 1, rotation: 0, autoAlpha: 1, duration: 0.62, ease: 'elastic.out(1, 0.55)' },
                );
            }

            const filterTabs = stack.querySelectorAll<HTMLElement>('.filter-tabs > button');
            if (filterTabs.length)
                gsap.from(filterTabs, {
                    y: 10,
                    autoAlpha: 0,
                    duration: 0.44,
                    stagger: 0.055,
                    ease: 'power3.out',
                    delay: 0.15,
                    clearProps: 'transform,opacity,visibility',
                });
            const archiveReadouts = stack.querySelectorAll<HTMLElement>('.records-toolbar > span');
            if (archiveReadouts.length)
                gsap.from(archiveReadouts, {
                    x: (index) => (index === 0 ? -14 : 14),
                    autoAlpha: 0,
                    duration: 0.46,
                    stagger: 0.08,
                    ease: 'power3.out',
                    delay: 0.2,
                    clearProps: 'transform,opacity,visibility',
                });

            const stations = stack.querySelectorAll<HTMLElement>('.queue-station');
            if (stations.length) {
                gsap.from(stations, {
                    x: -28,
                    rotationY: -16,
                    transformPerspective: 700,
                    autoAlpha: 0,
                    duration: 0.7,
                    stagger: 0.11,
                    ease: 'back.out(1.25)',
                    clearProps: 'transform,opacity,visibility',
                    delay: 0.3,
                });
                const queueValues = stack.querySelectorAll<HTMLElement>('.queue-number');
                const numberFormat = new Intl.NumberFormat(document.documentElement.lang || 'id');
                queueValues.forEach((node) => {
                    const target = Number(node.textContent?.replace(/\D/g, '') ?? 0);
                    if (!Number.isFinite(target)) return;
                    const counter = { value: 0 };
                    gsap.to(counter, {
                        value: target,
                        duration: 1,
                        delay: 0.58,
                        ease: 'power2.out',
                        onUpdate: () => {
                            node.textContent = numberFormat.format(Math.round(counter.value));
                        },
                    });
                });
                const coverageFill = stack.querySelector('.coverage-fill');
                if (coverageFill) {
                    gsap.fromTo(
                        coverageFill,
                        { scaleX: 0, transformOrigin: 'left' },
                        { scaleX: 1, duration: 1.25, delay: 0.62, ease: 'power3.inOut', clearProps: 'transform' },
                    );
                }
            }

            for (const section of belowFold) {
                gsap.from(section, {
                    y: 18,
                    autoAlpha: 0,
                    duration: 0.55,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                    scrollTrigger: { trigger: section, start: 'top 88%', once: true },
                });
            }
        },
        { scope: mainRef, dependencies: [routePath], revertOnUpdate: true },
    );

    // The pipeline label is derived, not stored: it has to follow the language
    // and the live queue together, and a stored string would freeze the old one.
    const pipeline = (() => {
        if (connection !== 'connected' || !queue) return { label: t('pipeline.waiting'), tone: 'muted' };
        if (queue.dead > 0) return { label: tn('pipeline.recovery', queue.dead), tone: 'danger' };
        if (queue.pending + queue.claimed > 0) return { label: t('pipeline.analyzing'), tone: 'warn' };
        if (queue.retry_wait > 0) return { label: tn('pipeline.retrying', queue.retry_wait), tone: 'warn' };
        return { label: t('pipeline.healthy'), tone: 'good' };
    })();

    useEchoPublic<QueueStatusPayload>('gmw', 'analysis_queue_status', setQueue);

    useEffect(() => {
        document.documentElement.dataset.theme = theme;
        document
            .querySelector('meta[name="theme-color"]')
            ?.setAttribute('content', theme === 'light' ? '#eef2f6' : '#05080d');
        try {
            localStorage.setItem(THEME_KEY, theme);
        } catch {
            // Storage blocked: the theme still applies for this document.
        }
    }, [theme, routePath]);

    useEffect(() => {
        if (connection !== 'connected') setQueue(null);
    }, [connection]);

    useEffect(() => () => requestRef.current?.abort(), []);

    useEffect(() => {
        if (!isMobile) setMenuOpen(false);
    }, [isMobile]);

    useEffect(() => {
        if (!isMobile || !menuOpen) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        railRef.current?.querySelector<HTMLButtonElement>('button')?.focus();

        function handleKey(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                setMenuOpen(false);
                menuTriggerRef.current?.focus();
            }
            if (event.key !== 'Tab') return;
            const focusable = railRef.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled])');
            if (!focusable?.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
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
        };
    }, [isMobile, menuOpen]);

    useEffect(() => {
        if (!assistantOpen) return;
        if (chatBusy === null) assistantInputRef.current?.focus();
        function handleEscape(event: KeyboardEvent) {
            if (event.key !== 'Escape') return;
            setAssistantOpen(false);
            assistantTriggerRef.current?.focus();
        }
        document.addEventListener('keydown', handleEscape);
        return () => document.removeEventListener('keydown', handleEscape);
    }, [assistantOpen, chatBusy]);

    useEffect(() => {
        if (assistantOpen) transcriptEndRef.current?.scrollIntoView({ block: 'nearest' });
    }, [chatHistory, chatBusy, assistantOpen]);

    function beginRequest(operation: 'history' | 'send' | 'clear') {
        if (busyRef.current) return null;
        busyRef.current = true;
        setChatBusy(operation);
        setChatError('');
        const controller = new AbortController();
        requestRef.current = controller;
        return controller;
    }

    function finishRequest() {
        busyRef.current = false;
        requestRef.current = null;
        setChatBusy(null);
    }

    async function loadHistory() {
        const controller = beginRequest('history');
        if (!controller) return;
        try {
            const response = await fetch(
                `/api/v1/chatbot/history?userId=${encodeURIComponent(chatUserId())}&limit=20`,
                { signal: controller.signal },
            );
            if (!response.ok) throw new Error('History request failed');
            const data = (await response.json()) as { items: ChatMessage[] };
            setChatHistory([...data.items].reverse());
            historyLoadedRef.current = true;
        } catch {
            if (!controller.signal.aborted) setChatError(t('assistant.historyFailed'));
        } finally {
            finishRequest();
        }
    }

    function toggleAssistant(trigger: HTMLButtonElement) {
        assistantTriggerRef.current = trigger;
        setAssistantOpen((open) => !open);
        if (!assistantOpen && !historyLoadedRef.current) void loadHistory();
    }

    function closeAssistant() {
        setAssistantOpen(false);
        assistantTriggerRef.current?.focus();
    }

    function closeMenu() {
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
    }

    async function sendChat(event: FormEvent) {
        event.preventDefault();
        const message = chatInput.trim();
        if (!message) return;
        const controller = beginRequest('send');
        if (!controller) return;
        setChatInput('');
        try {
            const response = await fetch('/api/v1/chatbot/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: chatUserId(), message }),
                signal: controller.signal,
            });
            if (!response.ok) throw new Error('Send request failed');
            const data = (await response.json()) as { reply: string };
            setChatHistory((history) => [
                ...history,
                { id: String(Date.now()), userMessage: message, botResponse: data.reply },
            ]);
            historyLoadedRef.current = true;
        } catch {
            if (!controller.signal.aborted) {
                setChatInput(message);
                setChatError(t('assistant.sendFailed'));
            }
        } finally {
            finishRequest();
            assistantInputRef.current?.focus();
        }
    }

    async function clearChat() {
        const controller = beginRequest('clear');
        if (!controller) return;
        try {
            const response = await fetch(`/api/v1/chatbot/history?userId=${encodeURIComponent(chatUserId())}`, {
                method: 'DELETE',
                signal: controller.signal,
            });
            if (!response.ok) throw new Error('Clear request failed');
            setChatHistory([]);
            historyLoadedRef.current = true;
        } catch {
            if (!controller.signal.aborted) setChatError(t('assistant.clearFailed'));
        } finally {
            finishRequest();
        }
    }

    return (
        <div className="app-shell">
            <div className="ground" aria-hidden="true">
                <div className="ground-grid" />
                <div className="ground-bloom" />
            </div>
            <a className="skip-link" href="#main-content">
                {t('common.skipToContent')}
            </a>
            {menuOpen && (
                <button
                    type="button"
                    className="menu-backdrop"
                    onClick={closeMenu}
                    aria-label={t('common.closeNavigation')}
                    tabIndex={-1}
                />
            )}
            <aside
                ref={railRef}
                id="workspace-navigation"
                className={`side-rail ${menuOpen ? 'side-rail-open' : ''}`}
                aria-label={t('common.workspaceNavigation')}
                inert={isMobile && !menuOpen}
            >
                <div className="rail-topline">
                    <Link
                        href="/dashboard"
                        className="brand-lockup"
                        onClick={() => setMenuOpen(false)}
                        aria-label={t('common.brandHome')}
                    >
                        <span className="brand-mark">
                            <BrandMark size={38} />
                        </span>
                        <span>
                            <strong>{t('common.appName')}</strong>
                            <small>{t('common.brandSubtitle')}</small>
                        </span>
                    </Link>
                    <button
                        type="button"
                        className="icon-button rail-close"
                        onClick={closeMenu}
                        aria-label={t('common.closeNavigation')}
                    >
                        <X size={18} />
                    </button>
                </div>

                <div className="rail-caption">
                    <span>{t('common.workspace')}</span>
                    <span className="rail-rule" />
                </div>
                <nav className="primary-nav" aria-label={t('common.primaryNavigation')}>
                    {navItems.map((item) => {
                        const Icon = navIcons[item.href as keyof typeof navIcons] ?? Activity;
                        const isActive = active?.href === item.href;
                        return (
                            <Link
                                key={item.href}
                                href={item.href}
                                onClick={() => setMenuOpen(false)}
                                className={`nav-link ${isActive ? 'nav-link-active' : ''}`}
                                aria-current={isActive ? 'page' : undefined}
                            >
                                <span className="nav-index" aria-hidden="true">
                                    {String(item.order).padStart(2, '0')}
                                </span>
                                <span className="nav-icon">
                                    <Icon size={18} strokeWidth={isActive ? 2.2 : 1.8} />
                                </span>
                                <span className="nav-copy">
                                    <strong>{t(item.labelKey)}</strong>
                                    <small>{t(item.descriptionKey)}</small>
                                </span>
                                {isActive && <span className="nav-current" aria-hidden="true" />}
                            </Link>
                        );
                    })}
                </nav>

                <div className="rail-bottom">
                    <div className="rail-caption">
                        <span>{t('common.system')}</span>
                        <span className="rail-rule" />
                    </div>
                    <div className="system-card">
                        <div className="system-card-head">
                            <span className={`status-dot status-${pipeline.tone}`} />
                            <span>{pipeline.label}</span>
                        </div>
                        <div className="system-card-detail">
                            {connection === 'connected'
                                ? t('pipeline.gatewayConnected')
                                : t('pipeline.gatewayDisconnected')}
                        </div>
                        <div className="system-card-meta">
                            <Radio size={12} />
                            <span>{t('common.autoModeration')}</span>
                        </div>
                    </div>
                    <div className="rail-footer">
                        <span className="avatar-small">P</span>
                        <span>
                            <strong>{t('common.publicReader')}</strong>
                            <small>{t('common.readOnlySession')}</small>
                        </span>
                    </div>
                </div>
            </aside>

            <div className="main-column">
                <header className="topbar">
                    <div className="topbar-left">
                        <button
                            ref={menuTriggerRef}
                            type="button"
                            className="icon-button menu-trigger"
                            onClick={() => setMenuOpen(true)}
                            aria-label={t('common.openNavigation')}
                            aria-expanded={menuOpen}
                            aria-controls="workspace-navigation"
                        >
                            <Menu size={20} />
                        </button>
                        <div className="breadcrumb">
                            <span>{t('common.workspace')}</span>
                            <span className="breadcrumb-slash">/</span>
                            <strong>{active ? t(active.labelKey) : t('nav.dashboard.label')}</strong>
                        </div>
                    </div>
                    <div className="topbar-actions">
                        <div className="live-indicator" role="status" aria-live="polite">
                            <span className={`status-dot status-${pipeline.tone}`} />
                            <span>{pipeline.label}</span>
                        </div>
                        <button
                            type="button"
                            className="icon-button theme-toggle"
                            onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
                            aria-label={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
                            title={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
                        >
                            {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
                        </button>
                        <LanguageSwitcher locale={locale} path={url} csrfToken={props.csrfToken ?? ''} />
                        <button
                            type="button"
                            className="assistant-trigger"
                            onClick={(event) => toggleAssistant(event.currentTarget)}
                            aria-expanded={assistantOpen}
                            aria-controls="gmw-assistant"
                        >
                            <AssistantSprite size={20} className="assistant-trigger-sprite" />
                            <span>{t('assistant.trigger')}</span>
                        </button>
                    </div>
                </header>

                <main id="main-content" className="page-frame route-in" tabIndex={-1} ref={mainRef}>
                    {children}
                </main>
                <footer className="page-footer">
                    <span className="footer-brand">
                        <BrandMark size={16} className="footer-brand-mark" />
                        <span>GMW / GUILD MODERATION WATCHER</span>
                    </span>
                    <span>{t('common.footerNote')}</span>
                </footer>
            </div>

            <button
                type="button"
                className="mobile-assistant-trigger"
                onClick={(event) => toggleAssistant(event.currentTarget)}
                aria-label={t('assistant.open')}
                aria-expanded={assistantOpen}
                aria-controls="gmw-assistant"
            >
                <AssistantSprite size={28} />
            </button>

            {assistantOpen && (
                <section
                    id="gmw-assistant"
                    className="assistant-panel"
                    role="dialog"
                    aria-modal="false"
                    aria-labelledby="assistant-heading"
                >
                    <div className="assistant-header">
                        <div className="assistant-title">
                            <span className="assistant-orb">
                                <AssistantSprite size={32} />
                            </span>
                            <div>
                                <strong id="assistant-heading">{t('assistant.title')}</strong>
                                <small>{t('assistant.subtitle')}</small>
                            </div>
                        </div>
                        <div className="assistant-header-actions">
                            <button
                                type="button"
                                className="icon-button"
                                onClick={() => void clearChat()}
                                disabled={chatBusy !== null || chatHistory.length === 0}
                                title={t('assistant.clearHistory')}
                                aria-label={t('assistant.clearHistory')}
                            >
                                {chatBusy === 'clear' ? <Spinner size={16} /> : <Trash2 size={16} />}
                            </button>
                            <button
                                type="button"
                                className="icon-button"
                                onClick={closeAssistant}
                                title={t('assistant.close')}
                                aria-label={t('assistant.close')}
                            >
                                <X size={18} />
                            </button>
                        </div>
                    </div>
                    <div className="assistant-body" aria-busy={chatBusy !== null}>
                        {chatHistory.length === 0 && chatBusy === null && !chatError && (
                            <div className="assistant-empty">
                                <div className="assistant-empty-frame">
                                    <AssistantSprite size={64} className="assistant-empty-sprite" />
                                </div>
                                <strong>{t('assistant.emptyTitle')}</strong>
                                <p>{t('assistant.emptyBody')}</p>
                            </div>
                        )}
                        <div role="log" aria-label={t('assistant.conversation')}>
                            {chatHistory.map((item) => (
                                <div key={item.id} className="assistant-turn">
                                    <div className="assistant-user">{item.userMessage}</div>
                                    <div className="assistant-reply">{item.botResponse}</div>
                                </div>
                            ))}
                        </div>
                        {chatBusy && (
                            <div className="assistant-loading" role="status" aria-live="polite">
                                <span />
                                <span />
                                <span />
                                {chatBusy === 'send'
                                    ? t('assistant.loadingSend')
                                    : chatBusy === 'history'
                                      ? t('assistant.loadingHistory')
                                      : t('assistant.loadingClear')}
                            </div>
                        )}
                        {chatError && (
                            <div className="assistant-error" role="alert" aria-live="assertive">
                                <p>{chatError}</p>
                                {!historyLoadedRef.current && (
                                    <button
                                        type="button"
                                        className="text-button"
                                        onClick={() => void loadHistory()}
                                        disabled={chatBusy !== null}
                                    >
                                        {t('assistant.retryHistory')}
                                    </button>
                                )}
                            </div>
                        )}
                        <div ref={transcriptEndRef} />
                    </div>
                    <form className="assistant-compose" onSubmit={(event) => void sendChat(event)}>
                        <input
                            ref={assistantInputRef}
                            value={chatInput}
                            onChange={(event) => setChatInput(event.target.value)}
                            placeholder={t('assistant.placeholder')}
                            aria-label={t('assistant.inputLabel')}
                            disabled={chatBusy !== null}
                        />
                        <button
                            type="submit"
                            disabled={chatBusy !== null || !chatInput.trim()}
                            aria-busy={chatBusy === 'send'}
                            aria-label={chatBusy === 'send' ? t('assistant.loadingSend') : t('assistant.send')}
                        >
                            {chatBusy === 'send' ? <Spinner size={16} /> : <Send size={16} />}
                        </button>
                    </form>
                </section>
            )}
        </div>
    );
}
