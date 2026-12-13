import { Head, usePage } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import { ArrowDown, ArrowUpRight, FileText, Hash, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { Shell } from '@/layouts/Shell';
import { formatDateTime, formatNumber } from '@/lib/format';
import { useDebouncedCallback } from '@/lib/use-debounced-callback';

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
    verdict_analysis?: string | null;
    verdict_confidence?: number | null;
    verdict_action?: string | null;
    verdict_categories: string[];
}

interface MessagesProps {
    channels: Array<{ id: string; name: string; messageCount: number }>;
    messages: {
        items: MessageItem[];
        nextCursor: string | null;
        searchTruncated?: boolean;
        searchScanLimit?: number;
    };
}

type MessageFilters = { channel: string; search: string };

function verdictPresentation(status: string | null, action?: string | null, aiStatus?: string | null) {
    const previous = Boolean(
        status && aiStatus && ['pending', 'claimed', 'retry_wait', 'dead', 'skipped'].includes(aiStatus),
    );
    const label = previous ? 'Keputusan sebelumnya: ' : '';
    if (previous) {
        const result =
            status === 'deleted'
                ? action === 'reset_nickname'
                    ? 'pelanggaran nama'
                    : 'pelanggaran terdeteksi'
                : status === 'clean'
                  ? 'tidak ada pelanggaran'
                  : status === 'error'
                    ? 'analisis gagal'
                    : status;
        return { label: `${label}${result}`, tone: 'neutral' };
    }
    if (status === 'deleted')
        return { label: action === 'reset_nickname' ? 'Pelanggaran nama' : 'Pelanggaran terdeteksi', tone: 'danger' };
    if (status === 'clean') return { label: 'Tidak ada pelanggaran', tone: 'good' };
    if (status === 'error') return { label: 'Analisis gagal', tone: 'error' };
    return { label: status ? `Keputusan: ${status}` : 'Menunggu keputusan', tone: 'neutral' };
}

export default function Messages({ channels, messages }: MessagesProps) {
    const { url } = usePage();
    const urlQuery = url.split('?')[1]?.split('#')[0] ?? '';
    const initialQuery = new URLSearchParams(urlQuery);
    const [items, setItems] = useState(messages.items);
    const [nextCursor, setNextCursor] = useState(messages.nextCursor);
    const [searchTruncated, setSearchTruncated] = useState(Boolean(messages.searchTruncated));
    const [searchScanLimit, setSearchScanLimit] = useState(messages.searchScanLimit ?? 0);
    const [channelId, setChannelId] = useState(initialQuery.get('channelId') ?? '');
    const [search, setSearch] = useState(initialQuery.get('search') ?? '');
    const [applied, setApplied] = useState<MessageFilters>({ channel: '', search: '' });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [refreshAvailable, setRefreshAvailable] = useState(false);
    const requestRef = useRef<AbortController | null>(null);
    const requestNumber = useRef(0);
    const requestPending = useRef(false);
    const hasOlderPages = useRef(false);
    const filtersRef = useRef(applied);
    const displayedFiltersRef = useRef(applied);
    const failedRequest = useRef<{ filters: MessageFilters; cursor?: string } | null>(null);
    const previousQuery = useRef<string | null>(null);

    useEffect(
        () => () => {
            requestRef.current?.abort();
            previousQuery.current = null;
        },
        [],
    );

    useEffect(() => {
        if (previousQuery.current === urlQuery) return;
        const firstVisit = previousQuery.current === null;
        previousQuery.current = urlQuery;
        const params = new URLSearchParams(urlQuery);
        const filters = { channel: params.get('channelId') ?? '', search: (params.get('search') ?? '').trim() };
        if (firstVisit && !filters.channel && !filters.search) return;
        setChannelId(filters.channel);
        setSearch(filters.search);
        filtersRef.current = filters;
        void loadMessages(filters);
    }, [urlQuery]);

    async function loadMessages(filters: MessageFilters, cursor?: string) {
        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        const request = ++requestNumber.current;
        requestPending.current = true;
        setLoading(true);
        setError('');
        failedRequest.current = null;
        if (!cursor) setRefreshAvailable(false);
        try {
            const params = new URLSearchParams();
            if (filters.channel) params.set('channelId', filters.channel);
            if (filters.search) params.set('search', filters.search);
            if (cursor) params.set('cursor', cursor);
            const response = await fetch(`/api/v1/messages?${params}`, { signal: controller.signal });
            if (!response.ok) throw new Error('Pesan tidak dapat dimuat. Coba lagi.');
            const data = (await response.json()) as MessagesProps['messages'];
            if (request !== requestNumber.current) return;
            setItems((previous) =>
                cursor
                    ? [...new Map([...previous, ...data.items].map((item) => [item.id, item])).values()]
                    : data.items,
            );
            setNextCursor(data.nextCursor);
            setSearchTruncated(Boolean(data.searchTruncated));
            setSearchScanLimit(data.searchScanLimit ?? 0);
            setApplied(filters);
            displayedFiltersRef.current = filters;
            hasOlderPages.current = Boolean(cursor);
        } catch (cause) {
            if (!controller.signal.aborted && request === requestNumber.current) {
                failedRequest.current = { filters, cursor };
                setError(cause instanceof Error ? cause.message : 'Pesan tidak dapat dimuat. Coba lagi.');
            }
        } finally {
            if (request === requestNumber.current) {
                requestPending.current = false;
                setLoading(false);
            }
        }
    }

    function applyFilters(filters: MessageFilters) {
        filtersRef.current = filters;
        void loadMessages(filters);
    }

    function refreshFromEvent() {
        if (hasOlderPages.current || requestPending.current || failedRequest.current) {
            setRefreshAvailable(true);
            return;
        }
        void loadMessages(filtersRef.current);
    }

    const scheduleRefreshFromEvent = useDebouncedCallback(refreshFromEvent);
    useEchoPublic('gmw', 'message_created', scheduleRefreshFromEvent);
    useEchoPublic('gmw', 'message_updated', scheduleRefreshFromEvent);
    useEchoPublic('gmw', 'message_deleted', scheduleRefreshFromEvent);
    useEchoPublic('gmw', 'message_analyzed', scheduleRefreshFromEvent);

    const filtered = Boolean(applied.channel || applied.search);
    const selectedFiltersDiffer = channelId !== applied.channel || search.trim() !== applied.search;
    const channelNames = new Map(channels.map((channel) => [channel.id, channel.name]));
    const totalCaptured = channels.reduce((total, channel) => total + channel.messageCount, 0);

    return (
        <Shell>
            <Head title="Arsip pesan — GMW" />
            <div className="page-stack">
                <div className="page-heading">
                    <div>
                        <span className="eyebrow">PERCAKAPAN, DENGAN KONTEKS</span>
                        <h1>
                            Arsip pesan<span className="heading-period">.</span>
                        </h1>
                        <p>Catatan guild yang rapi. Setiap pesan, analisis, dan keputusan dalam satu tempat.</p>
                    </div>
                    <div className="heading-actions">
                        <button
                            type="button"
                            className="button button-quiet"
                            disabled={loading}
                            onClick={() => void loadMessages(filtersRef.current)}
                        >
                            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                            Refresh
                        </button>
                    </div>
                </div>

                <section className="panel" aria-labelledby="archive-title">
                    <div className="panel-heading">
                        <div>
                            <div className="panel-kicker">LOG PESAN</div>
                            <h2 className="panel-title" id="archive-title">
                                Your community, recorded
                            </h2>
                        </div>
                        <span className="badge badge-neutral">
                            <FileText size={13} />
                            {formatNumber(totalCaptured)} retained
                        </span>
                    </div>
                    <div className="filter-toolbar">
                        <div className="filter-select">
                            <Hash size={15} aria-hidden />
                            <select
                                aria-label="Filter by channel"
                                value={channelId}
                                onChange={(event) => {
                                    setChannelId(event.target.value);
                                    applyFilters({ channel: event.target.value, search: applied.search });
                                }}
                            >
                                <option value="">Semua channel</option>
                                {channels.map((channel) => (
                                    <option key={channel.id} value={channel.id}>
                                        #{channel.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <form
                            className="filter-search-form"
                            onSubmit={(event) => {
                                event.preventDefault();
                                applyFilters({ channel: channelId, search: search.trim() });
                            }}
                        >
                            <div className="search-field">
                                <Search size={16} aria-hidden />
                                <input
                                    type="search"
                                    aria-label="Cari isi pesan"
                                    value={search}
                                    onChange={(event) => setSearch(event.target.value)}
                                    placeholder="Cari isi pesan…"
                                />
                            </div>
                            <button type="submit" className="button button-primary">
                                <SlidersHorizontal size={14} />
                                Search
                            </button>
                        </form>
                        {(filtered || channelId || search) && (
                            <button
                                type="button"
                                className="icon-button filter-reset"
                                aria-label="Hapus filter"
                                onClick={() => {
                                    setChannelId('');
                                    setSearch('');
                                    applyFilters({ channel: '', search: '' });
                                }}
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>
                    <div className="records-toolbar">
                        <span>
                            {formatNumber(items.length)} pesan dimuat
                            {applied.channel
                                ? ` di #${channelNames.get(applied.channel) ?? applied.channel}`
                                : ' di semua kanal'}
                            {applied.search ? ` yang cocok dengan “${applied.search}”` : ''}
                            {loading && selectedFiltersDiffer
                                ? ' · Memuat filter yang dipilih; menampilkan hasil sebelumnya'
                                : ''}
                        </span>
                        <span>
                            <span className="status-dot status-muted" />
                            Terbaru dulu
                        </span>
                    </div>
                    {refreshAvailable && (
                        <div className="refresh-banner" role="status">
                            <span>Aktivitas baru tersedia. Posisi Anda saat ini tersimpan.</span>
                            <button
                                type="button"
                                className="button button-quiet"
                                disabled={loading}
                                onClick={() => void loadMessages(filtersRef.current)}
                            >
                                Refresh feed
                                <ArrowUpRight size={14} />
                            </button>
                        </div>
                    )}
                    {error && (
                        <div className="error-banner" role="alert">
                            <span>
                                {error}
                                {selectedFiltersDiffer ? ' The previous filter results are still shown.' : ''}
                            </span>
                            <button
                                type="button"
                                className="button button-quiet"
                                disabled={loading}
                                onClick={() => {
                                    const failed = failedRequest.current;
                                    if (failed) void loadMessages(failed.filters, failed.cursor);
                                }}
                            >
                                Coba lagi
                            </button>
                        </div>
                    )}
                    <div className="record-list" aria-busy={loading}>
                        {items.map((message, index) => {
                            const verdict = verdictPresentation(
                                message.verdict_status,
                                message.verdict_action,
                                message.ai_status,
                            );
                            const channel = channelNames.get(message.channel_id) ?? message.channel_id;
                            return (
                                <article key={message.id} className="record-row">
                                    <div className={`record-avatar avatar-tone-${index % 5}`} aria-hidden>
                                        {message.username.slice(0, 2).toUpperCase()}
                                    </div>
                                    <div className="record-content">
                                        <div className="record-topline">
                                            <div className="record-topline-main">
                                                <span className="record-author">{message.username}</span>
                                                <span className="record-meta">
                                                    <Hash size={12} />
                                                    {channel}
                                                </span>
                                                <time
                                                    className="record-meta"
                                                    dateTime={new Date(message.created_at).toISOString()}
                                                >
                                                    {formatDateTime(message.created_at)}
                                                </time>
                                            </div>
                                            <span className={`badge badge-${verdict.tone}`}>
                                                <span
                                                    className={`status-dot status-${verdict.tone === 'neutral' ? 'muted' : verdict.tone}`}
                                                />
                                                {verdict.label}
                                            </span>
                                        </div>
                                        <p className="record-body">
                                            {(message.edited_content ?? message.content) || (
                                                <span className="record-meta">
                                                    Tidak ada teks · lampiran atau pesan sistem
                                                </span>
                                            )}
                                        </p>
                                        <div className="record-footer">
                                            <span className="record-id">ID pesan: {message.id}</span>
                                            {message.edited_content !== null && (
                                                <span className="record-category">Pesan diedit</span>
                                            )}
                                            {message.deleted_at && (
                                                <span className="record-category">Pesan dihapus dari Discord</span>
                                            )}
                                        </div>
                                        <AnalysisSummary
                                            messageId={message.id}
                                            status={message.verdict_status}
                                            reason={message.verdict_reason}
                                            analysis={message.verdict_analysis}
                                            confidence={message.verdict_confidence}
                                            categories={message.verdict_categories}
                                            action={message.verdict_action}
                                            aiStatus={message.ai_status}
                                        />
                                    </div>
                                </article>
                            );
                        })}
                        {items.length === 0 && (
                            <div className="empty-state">
                                <FileText size={30} strokeWidth={1.4} />
                                <h3>
                                    {filtered
                                        ? 'Tidak ada pesan yang cocok dengan filter ini'
                                        : 'Percakapan dimulai di sini'}
                                </h3>
                                <p>
                                    {filtered
                                        ? 'Coba kanal lain atau kata pencarian yang berbeda.'
                                        : 'Pesan guild yang tertangkap akan muncul di sini.'}
                                </p>
                            </div>
                        )}
                    </div>
                    <div className="pagination-footer">
                        <span>
                            {loading ? 'Memperbarui arsip…' : `Menampilkan ${formatNumber(items.length)} catatan`}
                        </span>
                        {searchTruncated && (
                            <span className="pagination-note">
                                Pencarian diperiksa pada {formatNumber(searchScanLimit)} pesan terbaru; hasil yang lebih
                                lama tidak ikut ditelusuri.
                            </span>
                        )}
                        {nextCursor ? (
                            <button
                                type="button"
                                className="button button-quiet"
                                disabled={loading}
                                onClick={() => void loadMessages(displayedFiltersRef.current, nextCursor)}
                            >
                                {loading ? <RefreshCw size={14} className="animate-spin" /> : <ArrowDown size={14} />}
                                Muat pesan sebelumnya
                            </button>
                        ) : (
                            <span className="record-meta">
                                {items.length > 0 ? 'Semua sudah termuat' : 'Menunggu pesan'}
                            </span>
                        )}
                    </div>
                </section>
            </div>
        </Shell>
    );
}
