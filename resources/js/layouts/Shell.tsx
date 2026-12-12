import { Link, usePage } from '@inertiajs/react';
import { useConnectionStatus, useEchoPublic } from '@laravel/echo-react';
import { Activity, Bot, FileText, LayoutDashboard, Menu, Radio, Send, Shield, Trash2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { activeNavItem, navItems } from '@/lib/navigation';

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
        return `visitor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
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

function getPipelineStatus(queue: QueueStatusPayload | null, connection: string) {
    if (connection !== 'connected' || !queue) return { label: 'Menunggu sinyal', tone: 'muted' };
    if (queue.dead > 0) return { label: `Perlu pemulihan · ${queue.dead}`, tone: 'danger' };
    if (queue.pending + queue.claimed > 0) return { label: 'Analisis berjalan', tone: 'warn' };
    if (queue.retry_wait > 0) return { label: `Menunggu ulang · ${queue.retry_wait}`, tone: 'warn' };
    return { label: 'Pipeline sehat', tone: 'good' };
}

export function Shell({ children }: { children: ReactNode }) {
    const { url } = usePage();
    const active = activeNavItem(url.split(/[?#]/)[0]);
    const connection = useConnectionStatus();
    const isMobile = useSyncExternalStore(subscribeMobile, getMobileSnapshot, getServerMobileSnapshot);
    const [queue, setQueue] = useState<QueueStatusPayload | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [assistantOpen, setAssistantOpen] = useState(false);
    const [chatInput, setChatInput] = useState('');
    const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
    const [chatBusy, setChatBusy] = useState<'history' | 'send' | 'clear' | null>(null);
    const [chatError, setChatError] = useState('');
    const railRef = useRef<HTMLElement>(null);
    const menuTriggerRef = useRef<HTMLButtonElement>(null);
    const assistantInputRef = useRef<HTMLInputElement>(null);
    const assistantTriggerRef = useRef<HTMLButtonElement | null>(null);
    const transcriptEndRef = useRef<HTMLDivElement>(null);
    const historyLoadedRef = useRef(false);
    const busyRef = useRef(false);
    const requestRef = useRef<AbortController | null>(null);
    const pipeline = getPipelineStatus(queue, connection);

    useEchoPublic<QueueStatusPayload>('gmw', 'analysis_queue_status', setQueue);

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
                {
                    signal: controller.signal,
                },
            );
            if (!response.ok) throw new Error('History request failed');
            const data = (await response.json()) as { items: ChatMessage[] };
            setChatHistory([...data.items].reverse());
            historyLoadedRef.current = true;
        } catch {
            if (!controller.signal.aborted)
                setChatError('Riwayat tidak dapat dimuat. Anda bisa mencoba lagi atau memulai percakapan baru.');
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
                setChatError('GMW tidak dapat membalas. Pesan Anda siap dicoba lagi.');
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
            if (!controller.signal.aborted) setChatError('Riwayat tidak dapat dihapus. Coba lagi.');
        } finally {
            finishRequest();
        }
    }

    return (
        <div className="app-shell">
            <a className="skip-link" href="#main-content">
                Lewati ke konten utama
            </a>
            {menuOpen && (
                <button
                    type="button"
                    className="menu-backdrop"
                    onClick={closeMenu}
                    aria-label="Tutup navigasi"
                    tabIndex={-1}
                />
            )}
            <aside
                ref={railRef}
                id="workspace-navigation"
                className={`side-rail ${menuOpen ? 'side-rail-open' : ''}`}
                aria-label="Navigasi ruang kerja"
                inert={isMobile && !menuOpen}
            >
                <div className="rail-topline">
                    <Link
                        href="/dashboard"
                        className="brand-lockup"
                        onClick={() => setMenuOpen(false)}
                        aria-label="GMW ringkasan"
                    >
                        <span className="brand-mark">
                            <Radio size={20} />
                        </span>
                        <span>
                            <strong>GMW</strong>
                            <small>guild moderation watcher</small>
                        </span>
                    </Link>
                    <button
                        type="button"
                        className="icon-button rail-close"
                        onClick={closeMenu}
                        aria-label="Tutup navigasi"
                    >
                        <X size={18} />
                    </button>
                </div>

                <div className="rail-caption">
                    <span>Ruang kerja</span>
                    <span className="rail-rule" />
                </div>
                <nav className="primary-nav" aria-label="Navigasi utama">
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
                                <span className="nav-icon">
                                    <Icon size={18} strokeWidth={isActive ? 2.2 : 1.8} />
                                </span>
                                <span className="nav-copy">
                                    <strong>{item.label}</strong>
                                    <small>{item.description}</small>
                                </span>
                                {isActive && <span className="nav-current" aria-hidden="true" />}
                            </Link>
                        );
                    })}
                </nav>

                <div className="rail-bottom">
                    <div className="rail-caption">
                        <span>Sistem</span>
                        <span className="rail-rule" />
                    </div>
                    <div className="system-card">
                        <div className="system-card-head">
                            <span className={`status-dot status-${pipeline.tone}`} />
                            <span>{pipeline.label}</span>
                        </div>
                        <div className="system-card-detail">
                            Gateway realtime {connection === 'connected' ? 'terhubung' : 'terputus'}
                        </div>
                        <div className="system-card-meta">
                            <Radio size={12} />
                            <span>Moderasi otomatis</span>
                        </div>
                    </div>
                    <div className="rail-footer">
                        <span className="avatar-small">P</span>
                        <span>
                            <strong>Pembaca publik</strong>
                            <small>Sesi hanya-baca</small>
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
                            aria-label="Open navigation"
                            aria-expanded={menuOpen}
                            aria-controls="workspace-navigation"
                        >
                            <Menu size={20} />
                        </button>
                        <div className="breadcrumb">
                            <span>Ruang kerja</span>
                            <span className="breadcrumb-slash">/</span>
                            <strong>{active?.label ?? 'Ringkasan'}</strong>
                        </div>
                    </div>
                    <div className="topbar-actions">
                        <div className="live-indicator" role="status">
                            <span className={`status-dot status-${pipeline.tone}`} />
                            <span>{pipeline.label}</span>
                        </div>
                        <button
                            type="button"
                            className="assistant-trigger"
                            onClick={(event) => toggleAssistant(event.currentTarget)}
                            aria-expanded={assistantOpen}
                            aria-controls="gmw-assistant"
                        >
                            <Bot size={17} />
                            <span>Tanya GMW</span>
                        </button>
                    </div>
                </header>

                <main id="main-content" className="page-frame route-in" tabIndex={-1}>
                    {children}
                </main>
                <footer className="page-footer">
                    <span>GMW / GUILD MODERATION WATCHER</span>
                    <span>Catatan moderasi, dengan konteks.</span>
                </footer>
            </div>

            <button
                type="button"
                className="mobile-assistant-trigger"
                onClick={(event) => toggleAssistant(event.currentTarget)}
                aria-label="Buka asisten GMW"
                aria-expanded={assistantOpen}
                aria-controls="gmw-assistant"
            >
                <Bot size={20} />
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
                                <Bot size={18} />
                            </span>
                            <div>
                                <strong id="assistant-heading">Asisten GMW</strong>
                                <small>Pendamping operasional Anda</small>
                            </div>
                        </div>
                        <div className="assistant-header-actions">
                            <button
                                type="button"
                                className="icon-button"
                                onClick={() => void clearChat()}
                                disabled={chatBusy !== null || chatHistory.length === 0}
                                title="Hapus riwayat"
                                aria-label="Hapus riwayat"
                            >
                                <Trash2 size={16} />
                            </button>
                            <button
                                type="button"
                                className="icon-button"
                                onClick={closeAssistant}
                                title="Tutup asisten"
                                aria-label="Tutup asisten"
                            >
                                <X size={18} />
                            </button>
                        </div>
                    </div>
                    <div className="assistant-body" aria-busy={chatBusy !== null}>
                        {chatHistory.length === 0 && (
                            <div className="assistant-empty">
                                <Bot size={30} />
                                <strong>Tanya tentang dasbor</strong>
                                <p>Jelajahi aktivitas server, keputusan moderasi, dan riwayat pesan.</p>
                            </div>
                        )}
                        <div role="log" aria-label="Percakapan">
                            {chatHistory.map((item) => (
                                <div key={item.id} className="assistant-turn">
                                    <div className="assistant-user">{item.userMessage}</div>
                                    <div className="assistant-reply">{item.botResponse}</div>
                                </div>
                            ))}
                        </div>
                        {chatBusy && (
                            <div className="assistant-loading" role="status">
                                <span />
                                <span />
                                <span />
                                {chatBusy === 'send'
                                    ? 'GMW sedang memeriksa dasbor…'
                                    : chatBusy === 'history'
                                      ? 'Memuat percakapan…'
                                      : 'Menghapus riwayat…'}
                            </div>
                        )}
                        {chatError && (
                            <div className="assistant-error" role="alert">
                                <p>{chatError}</p>
                                {!historyLoadedRef.current && (
                                    <button
                                        type="button"
                                        className="text-button"
                                        onClick={() => void loadHistory()}
                                        disabled={chatBusy !== null}
                                    >
                                        Coba muat riwayat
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
                            placeholder="Tanya soal moderasi…"
                            aria-label="Pesan untuk GMW"
                            disabled={chatBusy !== null}
                        />
                        <button
                            type="submit"
                            disabled={chatBusy !== null || !chatInput.trim()}
                            aria-label="Kirim pesan"
                        >
                            <Send size={16} />
                        </button>
                    </form>
                </section>
            )}
        </div>
    );
}
