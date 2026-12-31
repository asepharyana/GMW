import { Link, usePage } from '@inertiajs/react';
import { useConnectionStatus, useEchoPublic } from '@laravel/echo-react';
import { Activity, FileText, LayoutDashboard, Menu, Radio, Send, Shield, Trash2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { AssistantSprite, BrandMark } from '@/components/BrandMark';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { Button, IconButton, StatusDot } from '@/components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import { useI18n } from '@/lib/i18n/provider';
import { activeNavItem, navItems } from '@/lib/navigation';
import { useIsDrawer } from '@/lib/use-media-query';
import { useScrollLock } from '@/lib/use-scroll-lock';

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

interface Tone {
    tone: 'neutral' | 'good' | 'danger' | 'error' | 'warn';
}

const navIcons = {
    '/dashboard': LayoutDashboard,
    '/messages': FileText,
    '/moderation': Shield,
} as const;

const CHAT_USER_KEY = 'gmw-chat-user';
const SUGGESTION_KEYS = ['assistant.suggestion1', 'assistant.suggestion2', 'assistant.suggestion3'] as const;

/** A stable id for this browser, so the assistant history is per-visitor. */
function chatUserId() {
    try {
        const existing = localStorage.getItem(CHAT_USER_KEY);
        if (existing) return existing;
        const id = `visitor-${crypto.randomUUID()}`;
        localStorage.setItem(CHAT_USER_KEY, id);
        return id;
    } catch {
        // Private mode / storage blocked: a per-tab id still beats one global.
        // `crypto.randomUUID` needs a secure context, `getRandomValues` does not.
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
        return `visitor-${Date.now().toString(36)}-${suffix}`;
    }
}

export function Shell({ children }: { children: ReactNode }) {
    const { t, tn, locale } = useI18n();
    const { url, props } = usePage<{ csrfToken?: string }>();
    const routePath = url.split(/[?#]/)[0];
    const active = activeNavItem(routePath);
    const connection = useConnectionStatus();
    const isDrawer = useIsDrawer();
    const [queue, setQueue] = useState<QueueStatusPayload | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [assistantOpen, setAssistantOpen] = useState(false);
    const [confirmClear, setConfirmClear] = useState(false);
    const [chatInput, setChatInput] = useState('');
    const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
    const [chatBusy, setChatBusy] = useState<'history' | 'send' | 'clear' | null>(null);
    const [chatError, setChatError] = useState('');
    const railRef = useRef<HTMLElement>(null);
    const mainRef = useRef<HTMLElement>(null);
    const menuTriggerRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLDialogElement>(null);
    const assistantInputRef = useRef<HTMLInputElement>(null);
    const assistantTriggerRef = useRef<HTMLButtonElement | null>(null);
    const transcriptEndRef = useRef<HTMLDivElement>(null);
    const historyLoadedRef = useRef(false);
    const busyRef = useRef(false);
    const requestRef = useRef<AbortController | null>(null);
    const firstRouteRef = useRef(true);

    useEchoPublic<QueueStatusPayload>('gmw', 'analysis_queue_status', setQueue);
    useScrollLock(menuOpen || assistantOpen);

    // The pipeline label is derived, not stored: it follows the language and
    // the live queue together. Recovery is amber (unfinished process), never
    // enforcement coral.
    const pipeline: Tone & { label: string } = (() => {
        if (connection !== 'connected' || !queue) return { label: t('pipeline.waiting'), tone: 'neutral' };
        if (queue.dead > 0) return { label: tn('pipeline.recovery', queue.dead), tone: 'warn' };
        if (queue.pending + queue.claimed > 0) return { label: t('pipeline.analyzing'), tone: 'warn' };
        if (queue.retry_wait > 0) return { label: tn('pipeline.retrying', queue.retry_wait), tone: 'warn' };
        return { label: t('pipeline.healthy'), tone: 'good' };
    })();

    useEffect(() => {
        if (connection !== 'connected') setQueue(null);
    }, [connection]);

    useEffect(() => () => requestRef.current?.abort(), []);

    // Close both overlays when the route changes, and focus the new main content
    // (but not on the initial render).
    useEffect(() => {
        setMenuOpen(false);
        setAssistantOpen(false);
        setConfirmClear(false);
        if (firstRouteRef.current) {
            firstRouteRef.current = false;
            return;
        }
        mainRef.current?.focus({ preventScroll: true });
    }, [url]);

    useEffect(() => {
        if (!isDrawer) setMenuOpen(false);
    }, [isDrawer]);

    useEffect(() => {
        if (!isDrawer || !menuOpen) return;
        railRef.current?.querySelector<HTMLElement>('button, a[href]')?.focus();

        function handleKey(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeMenu();
                return;
            }
            if (event.key !== 'Tab') return;
            const focusable = railRef.current?.querySelectorAll<HTMLElement>(
                'a[href], button:not([disabled]), select:not([disabled])',
            );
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
        return () => document.removeEventListener('keydown', handleKey);
    }, [isDrawer, menuOpen]);

    // Native <dialog> gives focus containment and Escape handling. Keep it
    // mounted so showModal()/close() never run against an unmounted node.
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (assistantOpen && !dialog.open) dialog.showModal();
        if (!assistantOpen && dialog.open) dialog.close();
    }, [assistantOpen]);

    useEffect(() => {
        if (assistantOpen && chatBusy === null) assistantInputRef.current?.focus();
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

    function openAssistant(trigger: HTMLButtonElement) {
        assistantTriggerRef.current = trigger;
        setAssistantOpen(true);
        setConfirmClear(false);
        if (!historyLoadedRef.current) void loadHistory();
    }

    function closeAssistant() {
        setAssistantOpen(false);
        setConfirmClear(false);
        dialogRef.current?.close();
        assistantTriggerRef.current?.focus();
    }

    function closeMenu() {
        setMenuOpen(false);
        menuTriggerRef.current?.focus();
    }

    async function submitChat(message: string) {
        const trimmed = message.trim();
        if (!trimmed) return;
        const controller = beginRequest('send');
        if (!controller) return;
        setChatInput('');
        try {
            const response = await fetch('/api/v1/chatbot/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: chatUserId(), message: trimmed }),
                signal: controller.signal,
            });
            if (!response.ok) throw new Error('Send request failed');
            const data = (await response.json()) as { reply: string };
            setChatHistory((history) => [
                ...history,
                { id: String(Date.now()), userMessage: trimmed, botResponse: data.reply },
            ]);
            historyLoadedRef.current = true;
        } catch {
            if (!controller.signal.aborted) {
                setChatInput(trimmed);
                setChatError(t('assistant.sendFailed'));
            }
        } finally {
            finishRequest();
            assistantInputRef.current?.focus();
        }
    }

    function sendChat(event: FormEvent) {
        event.preventDefault();
        void submitChat(chatInput);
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
            setConfirmClear(false);
        } catch {
            if (!controller.signal.aborted) setChatError(t('assistant.clearFailed'));
        } finally {
            finishRequest();
        }
    }

    const drawerOpen = isDrawer && menuOpen;

    return (
        <div className="app-shell">
            <div className="ground" aria-hidden="true">
                <div className="ground-grid" />
                <div className="ground-bloom" />
            </div>
            <a className="skip-link" href="#main-content">
                {t('common.skipToContent')}
            </a>
            {drawerOpen && (
                <button
                    type="button"
                    className="rail-scrim"
                    aria-label={t('common.closeNavigation')}
                    tabIndex={-1}
                    onClick={closeMenu}
                />
            )}
            <aside
                ref={railRef}
                id="workspace-navigation"
                className={`side-rail ${drawerOpen ? 'side-rail-open' : ''}`}
                aria-label={t('common.workspaceNavigation')}
                role={drawerOpen ? 'dialog' : undefined}
                aria-modal={drawerOpen ? true : undefined}
                inert={isDrawer && !menuOpen}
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
                    <IconButton
                        className="rail-close"
                        icon={X}
                        label={t('common.closeNavigation')}
                        onClick={closeMenu}
                    />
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
                                    <Icon size={18} strokeWidth={isActive ? 2.2 : 1.8} aria-hidden="true" />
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
                            <StatusDot tone={connection === 'connected' ? 'good' : 'neutral'} />
                            <span>
                                {connection === 'connected'
                                    ? t('pipeline.gatewayConnected')
                                    : t('pipeline.gatewayDisconnected')}
                            </span>
                        </div>
                        <div className="system-card-meta">
                            <Radio size={12} aria-hidden="true" />
                            <span>{t('common.autoModeration')}</span>
                        </div>
                    </div>
                    <div className="rail-footer">
                        <span className="avatar-small" aria-hidden="true">
                            P
                        </span>
                        <span>
                            <strong>{t('common.publicReader')}</strong>
                            <small>{t('common.readOnlySession')}</small>
                        </span>
                    </div>
                    <Link href="/welcome" className="rail-footer-link" onClick={() => setMenuOpen(false)}>
                        {t('common.howItWorks')}
                    </Link>
                    <div className="rail-drawer-locale">
                        <LanguageSwitcher
                            id="gmw-locale-drawer"
                            locale={locale}
                            path={url}
                            csrfToken={props.csrfToken ?? ''}
                        />
                    </div>
                </div>
            </aside>

            <div className="main-column">
                <header className="topbar">
                    <div className="topbar-left">
                        <IconButton
                            ref={menuTriggerRef}
                            className="menu-trigger"
                            icon={Menu}
                            iconSize={20}
                            label={t('common.openNavigation')}
                            aria-expanded={menuOpen}
                            aria-controls="workspace-navigation"
                            onClick={() => setMenuOpen(true)}
                        />
                        <div className="breadcrumb">
                            <span>{t('common.workspace')}</span>
                            <span className="breadcrumb-slash" aria-hidden="true">
                                /
                            </span>
                            <strong>{active ? t(active.labelKey) : t('nav.dashboard.label')}</strong>
                        </div>
                    </div>
                    <div className="topbar-actions">
                        <div className="live-indicator" role="status" aria-live="polite">
                            <StatusDot tone={pipeline.tone} />
                            <span>{pipeline.label}</span>
                        </div>
                        <ThemeToggle />
                        <LanguageSwitcher
                            id="gmw-locale-topbar"
                            locale={locale}
                            path={url}
                            csrfToken={props.csrfToken ?? ''}
                        />
                        <button
                            type="button"
                            className="assistant-trigger"
                            onClick={(event) => openAssistant(event.currentTarget)}
                            aria-expanded={assistantOpen}
                            aria-controls="gmw-assistant"
                            aria-label={t('assistant.trigger')}
                        >
                            <AssistantSprite size={20} className="assistant-trigger-sprite" />
                            <span>{t('assistant.trigger')}</span>
                        </button>
                    </div>
                </header>

                <div className="mobile-status" role="status" aria-live="polite">
                    <StatusDot tone={pipeline.tone} />
                    <span>{pipeline.label}</span>
                </div>

                <main id="main-content" className="page-frame" tabIndex={-1} ref={mainRef}>
                    {children}
                </main>
                <footer className="page-footer">
                    <span className="footer-brand">
                        <BrandMark size={16} className="footer-brand-mark" />
                        <span>GMW / GUILD MODERATION WATCHER</span>
                    </span>
                    <span>{t('common.footerNote')}</span>
                    <Link href="/welcome" className="footer-brand-link">
                        {t('common.howItWorks')}
                    </Link>
                </footer>
            </div>

            <dialog
                id="gmw-assistant"
                ref={dialogRef}
                className="assistant-sheet"
                aria-modal="true"
                aria-labelledby="assistant-heading"
                aria-describedby="assistant-subtitle"
                onCancel={(event) => {
                    event.preventDefault();
                    closeAssistant();
                }}
            >
                <div className="assistant-header">
                    <div className="assistant-title">
                        <span className="assistant-orb">
                            <AssistantSprite size={32} />
                        </span>
                        <div>
                            <strong id="assistant-heading">{t('assistant.title')}</strong>
                            <small id="assistant-subtitle">{t('assistant.subtitle')}</small>
                        </div>
                    </div>
                    <div className="assistant-header-actions">
                        <IconButton
                            icon={Trash2}
                            label={t('assistant.clearHistory')}
                            disabled={chatBusy !== null || chatHistory.length === 0}
                            onClick={() => setConfirmClear(true)}
                        />
                        <IconButton icon={X} label={t('assistant.close')} onClick={closeAssistant} />
                    </div>
                </div>

                {confirmClear && (
                    <div className="assistant-clear-confirm">
                        <span>{t('assistant.confirmClear')}</span>
                        <div className="assistant-clear-actions">
                            <Button
                                variant="quiet"
                                size="sm"
                                disabled={chatBusy !== null}
                                onClick={() => setConfirmClear(false)}
                            >
                                {t('assistant.cancel')}
                            </Button>
                            <Button
                                variant="danger"
                                size="sm"
                                loading={chatBusy === 'clear'}
                                onClick={() => void clearChat()}
                            >
                                {t('assistant.confirmClearAction')}
                            </Button>
                        </div>
                    </div>
                )}

                <div className="assistant-body" aria-busy={chatBusy !== null}>
                    {chatHistory.length === 0 && (
                        <div className="assistant-empty">
                            <span className="assistant-empty-frame">
                                <AssistantSprite size={64} />
                            </span>
                            <strong>{t('assistant.emptyTitle')}</strong>
                            <p>{t('assistant.emptyBody')}</p>
                            <div
                                className="assistant-suggestions"
                                role="group"
                                aria-label={t('assistant.suggestionsLabel')}
                            >
                                <span className="assistant-suggestions-label">{t('assistant.suggestionsLabel')}</span>
                                {SUGGESTION_KEYS.map((key) => (
                                    <button
                                        key={key}
                                        type="button"
                                        disabled={chatBusy !== null}
                                        onClick={() => void submitChat(t(key))}
                                    >
                                        {t(key)}
                                    </button>
                                ))}
                            </div>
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
                <form className="assistant-compose" onSubmit={sendChat}>
                    <label className="sr-only" htmlFor="gmw-assistant-input">
                        {t('assistant.inputLabel')}
                    </label>
                    <input
                        id="gmw-assistant-input"
                        ref={assistantInputRef}
                        value={chatInput}
                        onChange={(event) => setChatInput(event.target.value)}
                        placeholder={t('assistant.placeholder')}
                        disabled={chatBusy !== null}
                    />
                    <button
                        type="submit"
                        disabled={chatBusy !== null || !chatInput.trim()}
                        aria-label={t('assistant.send')}
                        title={t('assistant.send')}
                    >
                        <Send size={16} aria-hidden="true" />
                    </button>
                </form>
            </dialog>
        </div>
    );
}
