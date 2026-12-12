import { router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { useState } from 'react';
import { Shell } from '@/layouts/Shell';
import { formatDateTime } from '@/lib/format';

interface MessageItem {
    id: string;
    guild_id: string;
    channel_id: string;
    username: string;
    content: string;
    edited_content: string | null;
    created_at: number;
    deleted_at: number | null;
    ai_status: string;
    verdict_status: string | null;
    verdict_reason: string | null;
    verdict_categories: string[];
}

interface MessagesProps {
    guilds: Array<{ id: string; messageCount: number }>;
    channels: Array<{ id: string; name: string; messageCount: number }>;
    messages: {
        items: MessageItem[];
        nextCursor: string | null;
    };
}

export default function Messages({ channels, messages }: MessagesProps) {
    const [items, setItems] = useState<MessageItem[]>(messages.items);
    const [nextCursor, setNextCursor] = useState<string | null>(messages.nextCursor);
    const [channelId, setChannelId] = useState('');
    const [search, setSearch] = useState('');
    const [loading, setLoading] = useState(false);

    useEchoPublic('gmw', 'message_created', () => router.reload({ only: ['messages'] }));
    useEchoPublic('gmw', 'message_updated', () => router.reload({ only: ['messages'] }));
    useEchoPublic('gmw', 'message_deleted', () => router.reload({ only: ['messages'] }));
    useEchoPublic('gmw', 'message_analyzed', () => router.reload({ only: ['messages'] }));

    async function fetchFiltered(nextChannel: string, nextSearch: string, cursor?: string) {
        setLoading(true);
        try {
            const params = new URLSearchParams();
            if (nextChannel) params.set('channelId', nextChannel);
            if (nextSearch.trim()) params.set('search', nextSearch.trim());
            if (cursor) params.set('cursor', cursor);
            const res = await fetch(`/api/v1/messages?${params.toString()}`);
            if (res.ok) {
                const data = (await res.json()) as MessagesProps['messages'];
                setItems((prev) => (cursor ? [...prev, ...data.items] : data.items));
                setNextCursor(data.nextCursor);
            }
        } finally {
            setLoading(false);
        }
    }

    return (
        <Shell>
            <div className="space-y-6">
                <div className="flex flex-col gap-3 border-b border-(--panel-border) pb-4 sm:flex-row">
                    <select
                        value={channelId}
                        onChange={(e) => {
                            const val = e.target.value;
                            setChannelId(val);
                            void fetchFiltered(val, search);
                        }}
                        className="rounded-[2px] border border-(--input-border) bg-(--panel-bg) px-3 py-1.5 text-sm"
                    >
                        <option value="">Semua Channel</option>
                        {channels.map((ch) => (
                            <option key={ch.id} value={ch.id}>
                                #{ch.name}
                            </option>
                        ))}
                    </select>

                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void fetchFiltered(channelId, search);
                        }}
                        className="flex flex-1 gap-2"
                    >
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Cari isi pesan..."
                            className="flex-1 rounded-[2px] border border-(--input-border) bg-(--panel-bg) px-3 py-1.5 text-sm"
                        />
                        <button
                            type="submit"
                            className="rounded-[2px] bg-(--lime) px-4 py-1.5 font-mono text-xs font-semibold text-(--lime-ink)"
                        >
                            Cari
                        </button>
                    </form>
                </div>

                <div className="divide-y divide-(--panel-border)">
                    {items.map((msg) => (
                        <article key={msg.id} className="py-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="font-semibold text-(--text-primary)">{msg.username}</span>
                                    <span className="font-mono text-xs text-(--text-muted)">
                                        {formatDateTime(msg.created_at)}
                                    </span>
                                </div>

                                <div className="flex items-center gap-2 font-mono text-[11px]">
                                    <span className="rounded-[2px] border border-(--panel-border) px-2 py-0.5 text-(--text-muted)">
                                        queue: {msg.ai_status}
                                    </span>
                                    <span
                                        className={`rounded-[2px] px-2 py-0.5 font-medium ${
                                            msg.verdict_status === 'deleted'
                                                ? 'bg-(--color-danger-bg) text-(--color-danger)'
                                                : msg.verdict_status === 'clean'
                                                  ? 'bg-(--success-wash) text-(--success-base)'
                                                  : 'bg-(--panel-bg-subtle) text-(--text-muted)'
                                        }`}
                                    >
                                        verdict: {msg.verdict_status ?? 'unjudged'}
                                    </span>
                                </div>
                            </div>

                            <p className="mt-2 whitespace-pre-wrap text-sm text-(--text-secondary)">
                                {msg.edited_content ?? msg.content}
                            </p>

                            {msg.verdict_reason && (
                                <div className="mt-2 border-l-2 border-(--color-danger) pl-3 text-xs text-(--color-danger)">
                                    Alasan: {msg.verdict_reason}
                                </div>
                            )}
                        </article>
                    ))}
                    {items.length === 0 && (
                        <p className="py-6 text-sm text-(--text-muted)">Belum ada pesan tercatat.</p>
                    )}
                </div>

                {nextCursor && (
                    <button
                        type="button"
                        disabled={loading}
                        onClick={() => void fetchFiltered(channelId, search, nextCursor)}
                        className="w-full rounded-[2px] border border-(--panel-border) py-2 font-mono text-xs hover:bg-(--panel-bg-subtle)"
                    >
                        {loading ? 'Memuat...' : 'Muat lebih banyak'}
                    </button>
                )}
            </div>
        </Shell>
    );
}
