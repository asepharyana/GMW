import { Link, usePage } from '@inertiajs/react';
import { useConnectionStatus, useEchoPublic } from '@laravel/echo-react';
import { MessageSquare, Send, ShieldAlert, Trash2, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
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

function getRibbonLevel(queue: QueueStatusPayload | null, status: string) {
    if (queue && queue.dead > 0) return 'alert';
    if (status !== 'connected' || !queue) return 'unknown';
    if (queue.pending > 0 || queue.claimed > 0) return 'busy';
    return 'ok';
}

function getPulseLabel(queue: QueueStatusPayload | null, level: string) {
    switch (level) {
        case 'alert':
            return `Auto-recovery · ${queue?.dead ?? 0}`;
        case 'busy':
            return `Analyzing · ${(queue?.pending ?? 0) + (queue?.claimed ?? 0)} queued`;
        case 'ok':
            return 'Pipeline idle';
        default:
            return 'Pipeline unknown';
    }
}

export function Shell({ children }: { children: ReactNode }) {
    const { url } = usePage();
    const active = activeNavItem(url);
    const connectionStatus = useConnectionStatus();
    const [queue, setQueue] = useState<QueueStatusPayload | null>(null);

    useEchoPublic<QueueStatusPayload>('gmw', 'analysis_queue_status', (event) => {
        setQueue(event);
    });

    const level = getRibbonLevel(queue, connectionStatus);
    const ribbonClass =
        level === 'alert'
            ? 'ribbon-alert animate-breathe'
            : level === 'busy'
              ? 'ribbon-busy animate-breathe'
              : level === 'ok'
                ? 'ribbon-ok'
                : 'ribbon-unknown';

    const dotClass =
        level === 'alert'
            ? 'verdict-dot-deleted'
            : level === 'busy'
              ? 'verdict-dot-warning'
              : level === 'ok'
                ? 'verdict-dot-clean'
                : '';

    const [chatOpen, setChatOpen] = useState(false);
    const [chatInput, setChatInput] = useState('');
    const [chatLoading, setChatLoading] = useState(false);
    const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);

    async function loadHistory() {
        try {
            const res = await fetch('/api/v1/chatbot/history?userId=public-reader&limit=20');
            if (res.ok) {
                const data = (await res.json()) as { items: ChatMessage[] };
                setChatHistory(data.items.reverse());
            }
        } catch {
            // ignore
        }
    }

    async function handleSendChat(e: React.FormEvent) {
        e.preventDefault();
        const msg = chatInput.trim();
        if (!msg || chatLoading) return;
        setChatInput('');
        setChatLoading(true);
        try {
            const res = await fetch('/api/v1/chatbot/send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId: 'public-reader', message: msg }),
            });
            if (res.ok) {
                const data = (await res.json()) as { reply: string };
                setChatHistory((prev) => [
                    ...prev,
                    { id: String(Date.now()), userMessage: msg, botResponse: data.reply },
                ]);
            }
        } finally {
            setChatLoading(false);
        }
    }

    async function handleClearChat() {
        await fetch('/api/v1/chatbot/history?userId=public-reader', { method: 'DELETE' });
        setChatHistory([]);
    }

    return (
        <div className="relative min-h-dvh">
            <div className="field-dots -z-10" aria-hidden />

            <div className="flex">
                <aside className="hidden w-56 shrink-0 border-r border-(--rule-strong) bg-(--canvas-base) lg:flex lg:min-h-dvh lg:flex-col lg:justify-between lg:p-5">
                    <div>
                        <div className="mb-8 border-b border-(--panel-border) pb-4">
                            <div className="font-mono text-xs tracking-widest uppercase text-(--text-muted)">
                                Signal Desk
                            </div>
                            <div className="mt-1 text-lg font-semibold tracking-tight text-(--text-primary)">
                                GMW
                            </div>
                        </div>

                        <nav className="flex flex-col gap-1">
                            {navItems.map((item) => {
                                const isActive = active?.href === item.href;
                                return (
                                    <Link
                                        key={item.href}
                                        href={item.href}
                                        className={`flex items-center justify-between rounded-[2px] px-3 py-2 text-sm font-medium transition-colors ${
                                            isActive
                                                ? 'bg-(--lime) text-(--lime-ink)'
                                                : 'text-(--text-secondary) hover:bg-(--panel-bg-subtle)'
                                        }`}
                                    >
                                        <span>{item.label}</span>
                                    </Link>
                                );
                            })}
                        </nav>
                    </div>

                    <div className="border-t border-(--panel-border) pt-4 font-mono text-[11px] text-(--text-muted)">
                        <div>Single-tenant · Public</div>
                        <div className="mt-1">Serenity + Laravel Rust</div>
                    </div>
                </aside>

                <div className="min-w-0 flex-1">
                    <div className="sticky top-0 z-30 bg-(--canvas-base)/95 backdrop-blur-xs">
                        <div className={`h-[3px] w-full ${ribbonClass}`} />
                        <header className="flex h-12 items-center justify-between border-b border-(--panel-border) px-4 sm:px-8 lg:px-10">
                            <div className="flex items-center gap-3">
                                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-(--text-primary)">
                                    {active?.label ?? 'GMW'}
                                </span>
                                <span className="hidden text-xs text-(--text-muted) sm:inline">
                                    {active?.description}
                                </span>
                            </div>

                            <div className="flex items-center gap-3">
                                <span className="verdict-chip">
                                    <span className={`verdict-dot ${dotClass}`} aria-hidden />
                                    {getPulseLabel(queue, level)}
                                </span>
                            </div>
                        </header>
                    </div>

                    <main className="route-in launcher-clearance measure mx-auto min-w-0 px-4 pt-8 pb-24 sm:px-8 lg:px-10 lg:pb-8">
                        {children}
                    </main>
                </div>
            </div>

            <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-(--rule-strong) bg-(--canvas-base) lg:hidden">
                {navItems.map((item) => {
                    const isActive = active?.href === item.href;
                    return (
                        <Link
                            key={item.href}
                            href={item.href}
                            className={`flex-1 py-3 text-center font-mono text-xs font-medium ${
                                isActive ? 'bg-(--lime) text-(--lime-ink)' : 'text-(--text-secondary)'
                            }`}
                        >
                            {item.shortLabel}
                        </Link>
                    );
                })}
            </nav>

            <button
                type="button"
                onClick={() => {
                    const next = !chatOpen;
                    setChatOpen(next);
                    if (next && chatHistory.length === 0) void loadHistory();
                }}
                className="fixed right-4 bottom-16 z-40 flex items-center gap-2 rounded-[2px] border border-(--rule-strong) bg-(--panel-bg) px-3 py-2 font-mono text-xs font-medium text-(--text-primary) shadow-sm hover:bg-(--panel-bg-subtle) lg:bottom-5"
            >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>AI Watcher</span>
            </button>

            {chatOpen && (
                <div className="fixed right-4 bottom-28 z-50 flex h-96 w-80 flex-col rounded-[2px] border border-(--rule-strong) bg-(--panel-bg) shadow-lg sm:w-96 lg:bottom-16">
                    <div className="flex items-center justify-between border-b border-(--panel-border) px-3 py-2">
                        <div className="flex items-center gap-2 font-mono text-xs font-semibold">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            <span>GMW AI Watcher</span>
                        </div>
                        <div className="flex items-center gap-1">
                            <button
                                type="button"
                                onClick={() => void handleClearChat()}
                                className="p-1 text-(--text-muted) hover:text-(--text-primary)"
                                title="Hapus riwayat"
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                onClick={() => setChatOpen(false)}
                                className="p-1 text-(--text-muted) hover:text-(--text-primary)"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                    </div>

                    <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
                        {chatHistory.length === 0 && (
                            <p className="text-(--text-muted)">
                                Tanyakan kondisi server, pesan yang dihapus, atau aktivitas user.
                            </p>
                        )}
                        {chatHistory.map((item) => (
                            <div key={item.id} className="space-y-1">
                                <div className="rounded-[2px] bg-(--panel-bg-subtle) p-2 font-medium text-(--text-primary)">
                                    {item.userMessage}
                                </div>
                                <div className="whitespace-pre-wrap p-1 text-(--text-secondary)">
                                    {item.botResponse}
                                </div>
                            </div>
                        ))}
                    </div>

                    <form onSubmit={(e) => void handleSendChat(e)} className="flex border-t border-(--panel-border) p-2">
                        <input
                            type="text"
                            value={chatInput}
                            onChange={(e) => setChatInput(e.target.value)}
                            placeholder="Tanya GMW..."
                            className="flex-1 bg-transparent px-2 text-xs text-(--text-primary) outline-none"
                        />
                        <button
                            type="submit"
                            disabled={chatLoading}
                            className="rounded-[2px] bg-(--lime) px-2.5 py-1 text-(--lime-ink) disabled:opacity-50"
                        >
                            <Send className="h-3.5 w-3.5" />
                        </button>
                    </form>
                </div>
            )}
        </div>
    );
}
