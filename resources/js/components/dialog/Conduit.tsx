import { useEffect, useRef, useState } from 'react';
import { FocusScope } from '@/components/a11y/FocusScope';
import { useI18n } from '@/lib/i18n/provider';

/** Conduit: assistant/chatbot dialog — focus trap + restore, Escape closes. */
export interface ConduitProps {
    isOpen?: boolean;
    onClose?: () => void;
}

/** Wired to /api/v1/chatbot/* with the same payload contract as the previous Shell. */
export function Conduit({ isOpen = false, onClose }: ConduitProps = {}) {
    const { t } = useI18n();
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const dialogRef = useRef<HTMLDivElement | null>(null);
    const [open, setOpen] = useState(isOpen);
    const [input, setInput] = useState('');
    const [history, setHistory] = useState<{ userMessage: string; botResponse: string }[]>([]);
    const [busy, setBusy] = useState<'history' | 'send' | 'clear' | null>(null);
    const [error, setError] = useState('');
    const transcriptEndRef = useRef<HTMLDivElement>(null);
    const historyLoadedRef = useRef(false);
    const busyRef = useRef(false);
    const requestRef = useRef<AbortController | null>(null);

    useEffect(() => {
        setOpen(isOpen);
    }, [isOpen]);

    useEffect(() => {
        if (!open || !dialogRef.current) return;
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]');
        if (focusables.length) {
            focusables[0].focus();
        }
    }, [open]);

    useEffect(() => {
        if (!open) return;
        function handleKey(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                setOpen(false);
                onClose?.();
                triggerRef.current?.focus();
            }
        }
        document.addEventListener('keydown', handleKey);
        return () => document.removeEventListener('keydown', handleKey);
    }, [open, onClose]);

    function chatUserId(): string {
        try {
            const existing = localStorage.getItem('gmw-chat-user');
            if (existing) return existing;
            const id = `visitor-${crypto.randomUUID()}`;
            localStorage.setItem('gmw-chat-user', id);
            return id;
        } catch {
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
            return `visitor-${Date.now().toString(36)}-${suffix}`;
        }
    }

    async function loadHistory() {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy('history');
        try {
            const response = await fetch(`/api/v1/chatbot/history?userId=${encodeURIComponent(chatUserId())}&limit=20`);
            if (!response.ok) throw new Error('History request failed');
            const data = (await response.json()) as { items: { userMessage: string; botResponse: string }[] };
            setHistory([...data.items].reverse());
            historyLoadedRef.current = true;
        } catch {
            if (!requestRef.current?.signal.aborted) setError(t('assistant.historyFailed'));
        } finally {
            busyRef.current = false;
            setBusy(null);
        }
    }

    async function sendMessage(event: React.FormEvent) {
        event.preventDefault();
        const message = input.trim();
        if (!message) return;
        busyRef.current = true;
        setBusy('send');
        setInput('');
        setError('');
        try {
            const response = await fetch('/api/v1/chatbot/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: chatUserId(), message }),
            });
            if (!response.ok) throw new Error('Send request failed');
            const data = (await response.json()) as { botResponse: string };
            setHistory((prev) => [...prev, { userMessage: message, botResponse: data.botResponse }]);
            historyLoadedRef.current = true;
        } catch {
            if (!requestRef.current?.signal.aborted) {
                setError(t('assistant.sendFailed'));
            }
        } finally {
            busyRef.current = false;
            setBusy(null);
        }
    }

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                className="conduit-trigger"
                onClick={() => {
                    setOpen(true);
                    if (!historyLoadedRef.current) void loadHistory();
                }}
                aria-expanded={open}
                aria-controls="gmw-conduit"
                aria-label={t('assistant.trigger')}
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

            <FocusScope
                containerRef={dialogRef}
                restoreRef={triggerRef}
                active={open}
                onEscape={() => {
                    setOpen(false);
                    onClose?.();
                    triggerRef.current?.focus();
                }}
            >
                <div
                    ref={dialogRef}
                    id="gmw-conduit"
                    className={`conduit-dialog ${open ? 'conduit-open' : ''}`}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="conduit-heading"
                    hidden={!open}
                    style={{ display: open ? undefined : 'none' }}
                >
                    <div className="conduit-header">
                        <div className="conduit-title">
                            <strong id="conduit-heading">{t('assistant.title')}</strong>
                            <small>{t('assistant.subtitle')}</small>
                        </div>
                        <div className="conduit-header-actions">
                            <button
                                type="button"
                                className="icon-button"
                                onClick={() => {
                                    setHistory([]);
                                    setOpen(false);
                                    onClose?.();
                                    triggerRef.current?.focus();
                                }}
                                disabled={busy !== null || history.length === 0}
                                aria-label={t('assistant.clearHistory')}
                            >
                                <svg
                                    width="16"
                                    height="16"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="1.25"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                >
                                    <polyline points="3 6 5 6 21 6" />
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                </svg>
                            </button>
                            <button
                                type="button"
                                className="icon-button"
                                onClick={() => {
                                    setOpen(false);
                                    onClose?.();
                                    triggerRef.current?.focus();
                                }}
                                aria-label={t('assistant.close')}
                            >
                                <svg
                                    width="18"
                                    height="18"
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
                    </div>
                    <div className="conduit-body" aria-busy={busy !== null}>
                        {history.length === 0 && (
                            <div className="conduit-empty">
                                <strong>{t('assistant.emptyTitle')}</strong>
                                <p>{t('assistant.emptyBody')}</p>
                            </div>
                        )}
                        <div role="log" aria-label={t('assistant.conversation')}>
                            {history.map((item, index) => (
                                <div key={index} className="conduit-turn">
                                    <div className="conduit-user">{item.userMessage}</div>
                                    <div className="conduit-reply">{item.botResponse}</div>
                                </div>
                            ))}
                        </div>
                        {busy && (
                            <div className="conduit-loading" role="status" aria-live="polite">
                                {busy === 'send'
                                    ? t('assistant.loadingSend')
                                    : busy === 'history'
                                      ? t('assistant.loadingHistory')
                                      : t('assistant.loadingClear')}
                            </div>
                        )}
                        {error && (
                            <div className="conduit-error" role="alert" aria-live="assertive">
                                <p>{error}</p>
                                {!historyLoadedRef.current && (
                                    <button
                                        type="button"
                                        className="conduit-retry"
                                        onClick={() => void loadHistory()}
                                        disabled={busy !== null}
                                    >
                                        {t('assistant.retryHistory')}
                                    </button>
                                )}
                            </div>
                        )}
                        <div ref={transcriptEndRef} />
                    </div>
                    <form className="conduit-compose" onSubmit={sendMessage}>
                        <input
                            value={input}
                            onChange={(event) => setInput(event.target.value)}
                            placeholder={t('assistant.placeholder')}
                            aria-label={t('assistant.inputLabel')}
                            disabled={busy !== null}
                        />
                        <button
                            type="submit"
                            disabled={busy !== null || !input.trim()}
                            aria-label={t('assistant.send')}
                        >
                            <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.25"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                            >
                                <line x1="22" y1="2" x2="11" y2="13" />
                                <polygon points="22 2 15 22 11 13 22 2 22 2" />
                            </svg>
                        </button>
                    </form>
                </div>
            </FocusScope>
        </>
    );
}
