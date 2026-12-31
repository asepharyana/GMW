import { Head, router, usePage } from '@inertiajs/react';
import { useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { type MessageExtrasData, MessageExtras } from '@/components/MessageExtras';
import { Band, Rule } from '@/components/ui/surface';
import { WireLabel, ChapterHead, Kicker } from '@/components/ui/typography';
import { StatusDot, VerdictChip } from '@/components/ui/status';
import { SiftTabs, SiftSearch } from '@/components/ui/controls';
import { VoidState } from '@/components/ui/empty';
import { PersonMark } from '@/components/ui/identity';
import { Message } from '@/icons';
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

function filtersFromQuery(query: string): MessageFilters {
    const params = new URLSearchParams(query);
    return { channel: params.get('channelId') ?? '', search: (params.get('search') ?? '').trim() };
}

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
    const [revisions, setRevisions] = useState<Record<string, number>>({});

    const feed = useCursorFeed<MessageItem, MessageFilters, MessagePage>({
        initialItems: messages.items,
        initialCursor: messages.nextCursor,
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

    const reloadRef = useRef(feed.reload);
    reloadRef.current = feed.reload;
    useEffect(() => {
        const firstVisit = previousQueryRef.current === null;
        previousQueryRef.current = urlQuery;
        const filters = filtersFromQuery(urlQuery);
        if (firstVisit && !filters.channel && !filters.search) return;
        setChannelId(filters.channel);
        setSearch(filters.search);
        reloadRef.current(filters);
    }, [urlQuery, pageProps.messages]);

    const previousQueryRef = useRef<string | null>(null);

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

    const tabItems = [
        { key: '', label: t('messages.allChannels'), count: totalCaptured },
        ...channels.map((channel) => ({ key: channel.id, label: `#${channel.name}`, count: channel.messageCount })),
    ];

    return (
        <>
            <Head title={t('messages.title')} />
            <Band className="messages-page">
                <div className="toolbar-band">
                    <ChapterHead id="messages-heading">{t('messages.heading')}</ChapterHead>
                    <p className="toolbar-intro">{t('messages.intro')}</p>
                    <div className="toolbar-controls">
                        <SiftSearch
                            value={search}
                            onChange={(value) => setSearch(value)}
                            placeholder={t('messages.searchPlaceholder')}
                        />
                        <SiftTabs
                            tabs={tabItems}
                            activeKey={channelId}
                            onChange={(key) => {
                                setChannelId(key);
                                applyFilters({ channel: key, search: feed.appliedFilter.search });
                            }}
                        />
                        <button
                            type="button"
                            className="icon-button refresh-button"
                            disabled={feed.loading}
                            onClick={() => {
                                feed.reload(feed.appliedFilter);
                                channelsLoader.runNow();
                            }}
                        >
                            {t('common.refresh')}
                        </button>
                    </div>
                </div>
                <Rule />

                <section className="archive-section" aria-labelledby="archive-title">
                    <div className="band-head">
                        <div id="archive-title" className="archive-title-wrapper">
                            <Kicker>{t('messages.logKicker')}</Kicker>
                        </div>
                        <span className="retained-badge">
                            <StatusDot tone="info" />
                            {tn('messages.retained', totalCaptured)}
                        </span>
                    </div>
                    <div className="filter-toolbar">
                        <div className="filter-field">
                            <label className="wire-label">{t('messages.filterChannel')}</label>
                            <select
                                aria-label={t('messages.filterChannel')}
                                value={channelId}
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
                            <Message size={16} aria-hidden />
                            <input
                                type="search"
                                aria-label={t('messages.searchLabel')}
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                                placeholder={t('messages.searchPlaceholder')}
                            />
                            <button type="submit" className="button button-primary">
                                {t('messages.searchAction')}
                            </button>
                        </form>
                        {(filtered || channelId || search) && (
                            <button
                                type="button"
                                className="icon-button filter-reset"
                                aria-label={t('messages.clearFilters')}
                                onClick={() => {
                                    setChannelId('');
                                    setSearch('');
                                    applyFilters(NO_FILTERS);
                                }}
                            >
                                ✕
                            </button>
                        )}
                    </div>
                    <div className="records-toolbar">
                        <span>
                            {tn('messages.loaded', feed.items.length)}
                            {feed.appliedFilter.channel ? (
                                <>
                                    {t('messages.inChannel', {
                                        channel:
                                            channelNames.get(feed.appliedFilter.channel) ?? feed.appliedFilter.channel,
                                    })}{' '}
                                </>
                            ) : (
                                t('messages.inAllChannels')
                            )}
                            {feed.appliedFilter.search
                                ? t('messages.matching', { query: feed.appliedFilter.search })
                                : ''}
                            {feed.loading && selectedFiltersDiffer ? t('messages.staleFilter') : ''}
                        </span>
                        <span>
                            <StatusDot tone="muted" />
                            {t('messages.newestFirst')}
                        </span>
                    </div>
                    {feed.refreshAvailable && (
                        <div className="refresh-banner" role="status" aria-live="polite">
                            <span>{t('messages.refreshAvailable')}</span>
                            <button
                                type="button"
                                className="button button-quiet"
                                disabled={feed.loading}
                                onClick={() => feed.reload(feed.appliedFilter)}
                            >
                                {t('messages.refreshFeed')}
                            </button>
                        </div>
                    )}
                    {(cardError || channelsError) && (
                        <div className="error-banner" role="alert" aria-live="assertive">
                            <span>{cardError || channelsError}</span>
                            <button
                                type="button"
                                className="button button-quiet"
                                onClick={() => {
                                    setCardError('');
                                    setChannelsError('');
                                    cardSync.retry();
                                    channelsLoader.runNow();
                                }}
                            >
                                {t('common.retry')}
                            </button>
                        </div>
                    )}
                    {feed.error && (
                        <div className="error-banner" role="alert" aria-live="assertive">
                            <span>{`${feed.error}${selectedFiltersDiffer ? t('messages.staleResults') : ''}`}</span>
                            <button
                                type="button"
                                className="button button-quiet"
                                disabled={feed.loading}
                                onClick={feed.retryFailed}
                            >
                                {t('common.retry')}
                            </button>
                        </div>
                    )}
                    <div className="message-wire" aria-busy={feed.loading}>
                        {feed.items.map((message) => {
                            const verdict = verdictBadge(
                                t,
                                message.verdict_status,
                                message.verdict_action,
                                message.ai_status,
                            );
                            const channel = channelNames.get(message.channel_id) ?? message.channel_id;
                            return (
                                <article key={message.id} className="message-row wire-row">
                                    <div className="message-head">
                                        <PersonMark name={message.username} index={0} />
                                        <div className="message-head-main">
                                            <strong>{message.username}</strong>
                                            <span className="message-meta">
                                                <WireLabel>#{channel}</WireLabel>
                                                <time dateTime={new Date(message.created_at).toISOString()}>
                                                    {formatDateTime(message.created_at)}
                                                </time>
                                            </span>
                                        </div>
                                        <VerdictChip status={mapVerdictStatus(verdict.tone)} label={verdict.label} />
                                    </div>
                                    <p className="message-body">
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
                                    <div className="message-footer">
                                        <span className="message-id">
                                            {t('messages.messageId', { id: message.id })}
                                        </span>
                                        {message.edited_content !== null && (
                                            <span className="message-tag">{t('messages.edited')}</span>
                                        )}
                                        {message.deleted_at && (
                                            <span className="message-tag">{t('messages.deleted')}</span>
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
                                </article>
                            );
                        })}
                        {feed.items.length === 0 && (
                            <VoidState
                                title={filtered ? t('messages.emptyFilteredTitle') : t('messages.emptyTitle')}
                                body={filtered ? t('messages.emptyFilteredBody') : t('messages.emptyBody')}
                                icon={<Message size={30} aria-hidden />}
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
                                disabled={feed.loading}
                                onClick={feed.loadMore}
                            >
                                {t('messages.loadOlder')}
                            </button>
                        ) : (
                            <span className="record-meta">
                                {feed.items.length > 0 ? t('messages.allLoaded') : t('messages.waiting')}
                            </span>
                        )}
                    </div>
                </section>
            </Band>
        </>
    );
}

function mapVerdictStatus(tone: string): 'ok' | 'warn' | 'danger' | 'info' {
    if (tone === 'good') return 'ok';
    if (tone === 'danger') return 'danger';
    if (tone === 'error') return 'danger';
    return 'info';
}
