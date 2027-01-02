import { Head, router, usePage } from '@inertiajs/react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ArrowDown, FileText, Hash, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ListSkeleton, LoadingStatus, Spinner } from '@/components/Loading';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { type MessageExtrasData, MessageExtras } from '@/components/MessageExtras';
import { EmptyState, ErrorBanner, PageHeading, PanelHeading, RecordAvatar, RefreshBanner } from '@/components/ui';
import { fetchJson } from '@/lib/api';
import { compareMessagesNewestFirst } from '@/lib/feed-merge';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';
import { messageMatchesFilters } from '@/lib/message-cards';
import { contentText, readableText } from '@/lib/readable';
import { useCoalescedLoader } from '@/lib/use-coalesced-loader';
import { type CursorPage, useCursorFeed } from '@/lib/use-cursor-feed';
import { useRealtimeCards } from '@/lib/use-realtime-cards';
import { verdictBadge } from '@/lib/verdicts';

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
    extras?: MessageExtrasData | null;
}

interface MessagePage extends CursorPage<MessageItem> {
    searchTruncated?: boolean;
    searchScanLimit?: number;
}

interface MessagesProps {
    channels: Array<{ id: string; name: string; messageCount: number }>;
    messages: MessagePage;
}

type MessageFilters = { channel: string; search: string };

const NO_FILTERS: MessageFilters = { channel: '', search: '' };

/** The filter pair encoded in the URL, so a dashboard link lands pre-filtered. */
function filtersFromQuery(query: string): MessageFilters {
    const params = new URLSearchParams(query);
    return { channel: params.get('channelId') ?? '', search: (params.get('search') ?? '').trim() };
}

/** Keep toolbar filters in the URL so reloads, shares, and revisits agree. */
function queryFromFilters(filters: MessageFilters): string {
    const params = new URLSearchParams();
    if (filters.channel) params.set('channelId', filters.channel);
    if (filters.search) params.set('search', filters.search);
    return params.toString();
}

export default function Messages({ channels: initialChannels, messages }: MessagesProps) {
    const { t, tn } = useI18n();
    const { formatNumber, formatDateTime } = useFormatters();
    const { url, props: pageProps } = usePage<{ messages: MessagePage }>();
    const urlQuery = url.split('?')[1]?.split('#')[0] ?? '';
    const initialFilters = filtersFromQuery(urlQuery);
    const [channelId, setChannelId] = useState(initialFilters.channel);
    const [search, setSearch] = useState(initialFilters.search);
    const [channels, setChannels] = useState(initialChannels);
    const [cardError, setCardError] = useState('');
    const [channelsError, setChannelsError] = useState('');
    const [filterLoading, setFilterLoading] = useState(false);
    const [revisions, setRevisions] = useState<Record<string, number>>({});
    const previousQuery = useRef<string | null>(null);
    const pageRef = useRef<HTMLDivElement>(null);
    const messageSnapshots = useRef(new Map<string, string>());

    const feed = useCursorFeed<MessageItem, MessageFilters, MessagePage>({
        initialItems: messages.items,
        initialCursor: messages.nextCursor,
        // The page handler always renders the 50 latest unfiltered rows; the
        // query-string effect below applies URL filters right after mount.
        initialFilter: NO_FILTERS,
        keyOf: (item) => item.id,
        compare: compareMessagesNewestFirst,
        errorMessage: t('messages.loadFailed'),
        load: async (filters, cursor, signal) => {
            const params = new URLSearchParams();
            if (filters.channel) params.set('channelId', filters.channel);
            if (filters.search) params.set('search', filters.search);
            if (cursor) params.set('cursor', cursor);
            const response = await fetch(`/api/v1/messages?${params}`, { signal });
            if (!response.ok) throw new Error(t('messages.loadFailed'));
            return (await response.json()) as MessagePage;
        },
    });

    const channelsLoader = useCoalescedLoader(async (signal) => {
        try {
            const next = await fetchJson<MessagesProps['channels']>('/api/v1/messages/channels', signal);
            if (signal.aborted) return;
            setChannels(next);
            setChannelsError('');
        } catch {
            if (!signal.aborted) setChannelsError(t('messages.loadFailed'));
        }
    }, 300);

    const bumpRevision = (id: string) => setRevisions((previous) => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }));

    const cardSync = useRealtimeCards({
        errorMessage: t('common.realtimeFailed'),
        onError: setCardError,
        onRecover: () => setCardError(''),
        onEvent: (kind) => {
            if (kind === 'created' || kind === 'updated' || kind === 'deleted') channelsLoader.schedule();
        },
        onDeleted: (id, deletedAt) => {
            feed.updateItem(id, (item) => ({ ...item, deleted_at: deletedAt }));
            bumpRevision(id);
        },
        onCard: (id, card) => {
            if (!card || !messageMatchesFilters(card, feed.appliedFilter)) {
                feed.removeItem(id);
                return;
            }
            feed.upsertItem(card);
            bumpRevision(id);
        },
    });

    useGSAP(
        () => {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const root = pageRef.current;
            if (!root) return;
            const fresh: HTMLElement[] = [];
            const changed: HTMLElement[] = [];
            const byId = new Map(feed.items.map((item) => [item.id, item]));
            root.querySelectorAll<HTMLElement>('.record-row[data-motion-key]').forEach((row) => {
                const id = row.dataset.motionKey;
                const item = id ? byId.get(id) : undefined;
                if (!id || !item) return;
                const signature = [
                    item.content,
                    item.edited_content,
                    item.deleted_at,
                    item.ai_status,
                    item.verdict_status,
                    item.verdict_action,
                    item.verdict_reason,
                    item.verdict_confidence,
                    item.verdict_categories?.join(','),
                ].join('|');
                const previous = messageSnapshots.current.get(id);
                if (previous === undefined) fresh.push(row);
                else if (previous !== signature) changed.push(row);
                messageSnapshots.current.set(id, signature);
            });
            if (fresh.length) {
                gsap.from(fresh, {
                    x: 24,
                    y: 12,
                    rotationY: -5,
                    transformPerspective: 900,
                    autoAlpha: 0,
                    duration: 0.56,
                    stagger: 0.045,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                });
            }
            changed.forEach((row) => {
                gsap.fromTo(
                    row,
                    { x: -5, backgroundColor: 'rgba(184,226,199,0.54)' },
                    {
                        x: 0,
                        backgroundColor: '',
                        duration: 0.78,
                        ease: 'power2.out',
                        clearProps: 'transform,backgroundColor',
                    },
                );
            });
        },
        { scope: pageRef, dependencies: [feed.items] },
    );

    // A dashboard link or toolbar change updates the URL, and every Inertia
    // visit brings fresh page props. Reacting to both keeps the feed aligned
    // even when the URL is unchanged but the reader changed the filters.
    // `reload` is read through a ref because the feed object is rebuilt each
    // render and would otherwise re-run this effect on every pass.
    const reloadRef = useRef(feed.reload);
    reloadRef.current = feed.reload;
    useEffect(() => {
        const firstVisit = previousQuery.current === null;
        previousQuery.current = urlQuery;
        const filters = filtersFromQuery(urlQuery);
        if (firstVisit && !filters.channel && !filters.search) return;
        setChannelId(filters.channel);
        setSearch(filters.search);
        reloadRef.current(filters);
    }, [urlQuery, pageProps.messages]);

    const listLoading = feed.loading || filterLoading;
    const refreshing = listLoading || channelsLoader.loading || cardSync.loading;
    const filtered = Boolean(feed.appliedFilter.channel || feed.appliedFilter.search);
    const selectedFiltersDiffer =
        channelId !== feed.appliedFilter.channel || search.trim() !== feed.appliedFilter.search;
    const channelNames = new Map(channels.map((channel) => [channel.id, channel.name]));
    const totalCaptured = channels.reduce((total, channel) => total + channel.messageCount, 0);
    const searchTruncated = Boolean(feed.lastPage?.searchTruncated ?? messages.searchTruncated);
    const searchScanLimit = feed.lastPage?.searchScanLimit ?? messages.searchScanLimit ?? 0;

    function applyFilters(filters: MessageFilters) {
        if (listLoading) return;
        const query = queryFromFilters(filters);
        if (query === urlQuery) {
            feed.reload(filters);
            return;
        }
        router.visit(query ? `/messages?${query}` : '/messages', {
            replace: true,
            preserveState: true,
            preserveScroll: true,
            onStart: () => setFilterLoading(true),
            onFinish: () => setFilterLoading(false),
        });
    }

    return (
        <>
            <Head title={t('messages.title')} />
            <div className="page-stack messages-page" ref={pageRef}>
                <PageHeading
                    eyebrow={t('messages.eyebrow')}
                    title={t('messages.heading')}
                    intro={t('messages.intro')}
                    actions={
                        <button
                            type="button"
                            className="button button-quiet"
                            disabled={refreshing}
                            aria-busy={refreshing}
                            onClick={() => {
                                feed.reload(feed.appliedFilter);
                                channelsLoader.runNow();
                            }}
                        >
                            {refreshing ? <Spinner /> : <RefreshCw size={15} />}
                            {t('common.refresh')}
                        </button>
                    }
                />

                <section className="panel" aria-labelledby="archive-title">
                    <PanelHeading
                        id="archive-title"
                        kicker={t('messages.logKicker')}
                        title={t('messages.logTitle')}
                        aside={
                            <span className="badge badge-neutral">
                                <FileText size={13} />
                                {tn('messages.retained', totalCaptured)}
                            </span>
                        }
                    />
                    <div className="filter-toolbar">
                        <div className="filter-select">
                            <Hash size={15} aria-hidden />
                            <select
                                aria-label={t('messages.filterChannel')}
                                value={channelId}
                                disabled={listLoading}
                                onChange={(event) => {
                                    setChannelId(event.target.value);
                                    applyFilters({ channel: event.target.value, search: feed.appliedFilter.search });
                                }}
                            >
                                <option value="">{t('messages.allChannels')}</option>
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
                                    aria-label={t('messages.searchLabel')}
                                    value={search}
                                    onChange={(event) => setSearch(event.target.value)}
                                    placeholder={t('messages.searchPlaceholder')}
                                />
                            </div>
                            <button
                                type="submit"
                                className="button button-primary"
                                disabled={listLoading}
                                aria-busy={listLoading}
                            >
                                {listLoading ? <Spinner size={14} /> : <SlidersHorizontal size={14} />}
                                {t('messages.searchAction')}
                            </button>
                        </form>
                        {(filtered || channelId || search) && (
                            <button
                                type="button"
                                className="icon-button filter-reset"
                                aria-label={t('messages.clearFilters')}
                                disabled={listLoading}
                                onClick={() => {
                                    setChannelId('');
                                    setSearch('');
                                    applyFilters(NO_FILTERS);
                                }}
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>
                    <div className="records-toolbar">
                        <span>
                            {tn('messages.loaded', feed.items.length)}
                            {feed.appliedFilter.channel
                                ? t('messages.inChannel', {
                                      channel:
                                          channelNames.get(feed.appliedFilter.channel) ?? feed.appliedFilter.channel,
                                  })
                                : t('messages.inAllChannels')}
                            {feed.appliedFilter.search
                                ? t('messages.matching', { query: feed.appliedFilter.search })
                                : ''}
                            {feed.loading && selectedFiltersDiffer ? t('messages.staleFilter') : ''}
                        </span>
                        <span>
                            <span className="status-dot status-muted" />
                            {t('messages.newestFirst')}
                        </span>
                    </div>
                    {feed.refreshAvailable && (
                        <RefreshBanner
                            message={t('messages.refreshAvailable')}
                            label={t('messages.refreshFeed')}
                            disabled={listLoading}
                            onRefresh={() => feed.reload(feed.appliedFilter)}
                        />
                    )}
                    {(cardError || channelsError) && (
                        <ErrorBanner
                            message={cardError || channelsError}
                            retryLabel={t('common.retry')}
                            disabled={channelsLoader.loading || cardSync.loading}
                            onRetry={() => {
                                setCardError('');
                                setChannelsError('');
                                cardSync.retry();
                                channelsLoader.runNow();
                            }}
                        />
                    )}
                    {feed.error && (
                        <ErrorBanner
                            message={`${feed.error}${selectedFiltersDiffer ? t('messages.staleResults') : ''}`}
                            retryLabel={t('common.retry')}
                            disabled={listLoading}
                            onRetry={feed.retryFailed}
                        />
                    )}
                    {refreshing && <LoadingStatus label={listLoading ? t('messages.updating') : undefined} />}
                    <div className="record-list" aria-busy={listLoading}>
                        {listLoading && feed.items.length === 0 && <ListSkeleton />}
                        {feed.items.map((message, index) => {
                            const verdict = verdictBadge(
                                t,
                                message.verdict_status,
                                message.verdict_action,
                                message.ai_status,
                            );
                            const channel = channelNames.get(message.channel_id) ?? message.channel_id;
                            return (
                                <article key={message.id} className="record-row" data-motion-key={message.id}>
                                    <RecordAvatar name={message.username} index={index} />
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
                                            {message.edited_content || message.content ? (
                                                readableText(message.edited_content) ||
                                                readableText(message.content) || (
                                                    <span className="record-meta">
                                                        {contentText(
                                                            message.edited_content || message.content,
                                                            t('messages.noText'),
                                                            t('common.encryptedText'),
                                                        )}
                                                    </span>
                                                )
                                            ) : (
                                                <span className="record-meta">{t('messages.noText')}</span>
                                            )}
                                        </p>
                                        <MessageExtras extras={message.extras} />
                                        <div className="record-footer">
                                            <span className="record-id">
                                                {t('messages.messageId', { id: message.id })}
                                            </span>
                                            {message.edited_content !== null && (
                                                <span className="record-category">{t('messages.edited')}</span>
                                            )}
                                            {message.deleted_at && (
                                                <span className="record-category">{t('messages.deleted')}</span>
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
                                            refreshKey={revisions[message.id] ?? 0}
                                        />
                                    </div>
                                </article>
                            );
                        })}
                        {feed.items.length === 0 && !listLoading && !feed.error && (
                            <EmptyState
                                icon={FileText}
                                title={filtered ? t('messages.emptyFilteredTitle') : t('messages.emptyTitle')}
                                body={filtered ? t('messages.emptyFilteredBody') : t('messages.emptyBody')}
                            />
                        )}
                    </div>
                    <div className="pagination-footer">
                        <span role="status" aria-live="polite">
                            {feed.loading ? t('messages.updating') : tn('messages.showing', feed.items.length)}
                        </span>
                        {searchTruncated && (
                            <span className="pagination-note">
                                {t('messages.searchTruncated', { count: formatNumber(searchScanLimit) })}
                            </span>
                        )}
                        {feed.nextCursor ? (
                            <button
                                type="button"
                                className="button button-quiet"
                                disabled={listLoading}
                                aria-busy={feed.loadingMore}
                                onClick={feed.loadMore}
                            >
                                {feed.loadingMore ? <Spinner size={14} /> : <ArrowDown size={14} />}
                                {feed.loadingMore ? t('common.loading') : t('messages.loadOlder')}
                            </button>
                        ) : (
                            <span className="record-meta">
                                {!listLoading &&
                                    (feed.items.length > 0 ? t('messages.allLoaded') : t('messages.waiting'))}
                            </span>
                        )}
                    </div>
                </section>
            </div>
        </>
    );
}
