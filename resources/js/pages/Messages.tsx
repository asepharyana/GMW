import { Head, router, usePage } from '@inertiajs/react';
import { ArrowDown, FileText, Hash, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { type MessageExtrasData, MessageExtras } from '@/components/MessageExtras';
import {
    Badge,
    Button,
    EmptyState,
    ErrorBanner,
    IconButton,
    PageHeader,
    Readout,
    RecordAvatar,
    RefreshBanner,
    SelectInput,
    StatusDot,
    TextInput,
} from '@/components/ui';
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
    const { formatNumber, formatDateTime, formatLongDay } = useFormatters();
    const { url, props: pageProps } = usePage<{ messages: MessagePage }>();
    const urlQuery = url.split('?')[1]?.split('#')[0] ?? '';
    const initialFilters = filtersFromQuery(urlQuery);
    const [channelId, setChannelId] = useState(initialFilters.channel);
    const [search, setSearch] = useState(initialFilters.search);
    const [channels, setChannels] = useState(initialChannels);
    const [cardError, setCardError] = useState('');
    const [channelsError, setChannelsError] = useState('');
    const [revisions, setRevisions] = useState<Record<string, number>>({});
    const previousQuery = useRef<string | null>(null);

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

    const filtered = Boolean(feed.appliedFilter.channel || feed.appliedFilter.search);
    const selectedFiltersDiffer =
        channelId !== feed.appliedFilter.channel || search.trim() !== feed.appliedFilter.search;
    const channelNames = new Map(channels.map((channel) => [channel.id, channel.name]));
    const totalCaptured = channels.reduce((total, channel) => total + channel.messageCount, 0);
    const searchTruncated = Boolean(feed.lastPage?.searchTruncated ?? messages.searchTruncated);
    const searchScanLimit = feed.lastPage?.searchScanLimit ?? messages.searchScanLimit ?? 0;

    function applyFilters(filters: MessageFilters) {
        const query = queryFromFilters(filters);
        if (query === urlQuery) {
            feed.reload(filters);
            return;
        }
        router.visit(query ? `/messages?${query}` : '/messages', {
            replace: true,
            preserveState: true,
            preserveScroll: true,
        });
    }

    const applyFiltersRef = useRef(applyFilters);
    applyFiltersRef.current = applyFilters;

    useEffect(() => {
        const desired: MessageFilters = { channel: channelId, search: search.trim() };
        if (desired.search === feed.appliedFilter.search && desired.channel === feed.appliedFilter.channel) {
            return;
        }
        if (queryFromFilters(desired) === urlQuery) return;
        const timer = setTimeout(() => applyFiltersRef.current(desired), 350);
        return () => clearTimeout(timer);
    }, [search, channelId, feed.appliedFilter.search, feed.appliedFilter.channel, urlQuery]);

    const dayGroups: Array<{ label: string; items: MessageItem[] }> = [];
    for (const message of feed.items) {
        const label = formatLongDay(message.created_at);
        const last = dayGroups[dayGroups.length - 1];
        if (last && last.label === label) {
            last.items.push(message);
        } else {
            dayGroups.push({ label, items: [message] });
        }
    }

    return (
        <>
            <Head title={t('messages.title')} />
            <div className="messages-page">
                <PageHeader
                    title={t('messages.heading')}
                    intro={t('messages.intro')}
                    actions={
                        <Button
                            variant="quiet"
                            disabled={feed.loading}
                            onClick={() => {
                                feed.reload(feed.appliedFilter);
                                channelsLoader.runNow();
                            }}
                        >
                            <RefreshCw size={15} aria-hidden className={feed.loading ? 'animate-spin' : ''} />
                            {t('common.refresh')}
                        </Button>
                    }
                />

                <div className="archive-lead">
                    <Readout
                        variant="poster"
                        label={t('messages.archiveLabel')}
                        value={formatNumber(totalCaptured)}
                        note={t('messages.archiveNote')}
                    />
                    <Readout
                        variant="outline"
                        label={t('messages.loadedLabel')}
                        value={formatNumber(feed.items.length)}
                        note={t('messages.loadedNote')}
                    />
                </div>

                <div className="archive-toolbar">
                    <div className="archive-channel-field">
                        <SelectInput
                            id="messages-channel-filter"
                            label={t('messages.filterChannel')}
                            value={channelId}
                            onChange={(event) => {
                                const next = event.target.value;
                                setChannelId(next);
                                applyFilters({ channel: next, search: search.trim() });
                            }}
                        >
                            <option value="">{t('messages.allChannels')}</option>
                            {channels.map((channel) => (
                                <option key={channel.id} value={channel.id}>
                                    #{channel.name}
                                </option>
                            ))}
                        </SelectInput>
                    </div>
                    <form
                        className="archive-search-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            applyFilters({ channel: channelId, search: search.trim() });
                        }}
                    >
                        <div className="archive-search-field">
                            <TextInput
                                id="messages-search"
                                type="search"
                                label={t('messages.searchLabel')}
                                icon={Search}
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                                placeholder={t('messages.searchPlaceholder')}
                            />
                        </div>
                        <Button type="submit" variant="primary" leftIcon={SlidersHorizontal}>
                            {t('messages.searchAction')}
                        </Button>
                    </form>
                    {(filtered || channelId || search) && (
                        <div className="archive-toolbar-reset">
                            <IconButton
                                label={t('messages.clearFilters')}
                                tooltip={t('messages.clearFilters')}
                                icon={X}
                                onClick={() => {
                                    setChannelId('');
                                    setSearch('');
                                    applyFilters(NO_FILTERS);
                                }}
                            />
                        </div>
                    )}
                </div>

                <div className="records-toolbar">
                    <span>
                        {t('messages.loadedLabel')}: {formatNumber(feed.items.length)}
                        {feed.appliedFilter.channel
                            ? t('messages.inChannel', {
                                  channel: channelNames.get(feed.appliedFilter.channel) ?? feed.appliedFilter.channel,
                              })
                            : t('messages.inAllChannels')}
                        {feed.appliedFilter.search ? t('messages.matching', { query: feed.appliedFilter.search }) : ''}
                        {feed.loading && selectedFiltersDiffer ? t('messages.staleFilter') : ''}
                    </span>
                    <span>
                        <StatusDot tone="neutral" />
                        {t('messages.newestFirst')}
                    </span>
                </div>

                {feed.refreshAvailable && (
                    <RefreshBanner
                        message={t('messages.refreshAvailable')}
                        label={t('messages.refreshFeed')}
                        disabled={feed.loading}
                        onRefresh={() => feed.reload(feed.appliedFilter)}
                    />
                )}
                {(cardError || channelsError) && (
                    <ErrorBanner
                        message={cardError || channelsError}
                        retryLabel={t('common.retry')}
                        disabled={false}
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
                        disabled={feed.loading}
                        onRetry={feed.retryFailed}
                    />
                )}

                <div className="record-list" aria-busy={feed.loading}>
                    {dayGroups.length > 0 ? (
                        dayGroups.map((group, groupIndex) => (
                            <section key={groupIndex} className="day-group" aria-labelledby={`day-${groupIndex}`}>
                                <div className="day-head">
                                    <h2 id={`day-${groupIndex}`}>{group.label}</h2>
                                    <span>{tn('messages.dayCount', group.items.length)}</span>
                                </div>
                                {group.items.map((message, index) => {
                                    const verdict = verdictBadge(
                                        t,
                                        message.verdict_status,
                                        message.verdict_action,
                                        message.ai_status,
                                    );
                                    const channel = channelNames.get(message.channel_id) ?? message.channel_id;
                                    return (
                                        <article key={message.id} className="record-row">
                                            <div className="record-gutter">
                                                <RecordAvatar name={message.username} index={index} />
                                            </div>
                                            <div className="record-main">
                                                <div className="record-topline">
                                                    <div className="record-topline-main">
                                                        <span className="record-author">{message.username}</span>
                                                        <span className="record-meta">
                                                            <Hash size={12} aria-hidden />
                                                            {channel}
                                                        </span>
                                                        <time
                                                            className="record-meta"
                                                            dateTime={new Date(message.created_at).toISOString()}
                                                        >
                                                            {formatDateTime(message.created_at)}
                                                        </time>
                                                    </div>
                                                    <Badge tone={verdict.tone} dot>
                                                        {verdict.label}
                                                    </Badge>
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
                                            </div>
                                            <aside className="record-receipt">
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
                                            </aside>
                                        </article>
                                    );
                                })}
                            </section>
                        ))
                    ) : (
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
                        <Button variant="quiet" disabled={feed.loading} onClick={feed.loadMore}>
                            {feed.loading ? (
                                <RefreshCw size={14} className="animate-spin" aria-hidden />
                            ) : (
                                <ArrowDown size={14} aria-hidden />
                            )}
                            {t('messages.loadOlder')}
                        </Button>
                    ) : (
                        <span className="record-meta">
                            {feed.items.length > 0 ? t('messages.allLoaded') : t('messages.waiting')}
                        </span>
                    )}
                </div>
            </div>
        </>
    );
}
