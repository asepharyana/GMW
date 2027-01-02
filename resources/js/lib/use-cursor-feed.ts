import { useCallback, useEffect, useRef, useState } from 'react';
import { upsertSorted } from '@/lib/feed-merge';

/** The shape every cursor-paginated list endpoint returns. */
export interface CursorPage<T> {
    items: T[];
    nextCursor: string | null;
}

interface CursorFeedOptions<T, F, P extends CursorPage<T>> {
    /** The rows the page was server-rendered with. */
    initialItems: T[];
    initialCursor: string | null;
    /** The filter the server-rendered rows were produced with. */
    initialFilter: F;
    /** A stable identity for a row, used to merge pages without duplicates. */
    keyOf: (item: T) => string;
    /** Ordering used when a realtime card is inserted into the list. */
    compare?: (a: T, b: T) => number;
    /** Fetch one page. `cursor` is undefined for the first page of a filter. */
    load: (filter: F, cursor: string | undefined, signal: AbortSignal) => Promise<P>;
    /** Shown when the request fails for a reason other than abort. */
    errorMessage: string;
}

export interface CursorFeed<T, F, P extends CursorPage<T>> {
    items: T[];
    nextCursor: string | null;
    /** The whole payload of the last successful load, for page-specific extras. */
    lastPage: P | null;
    loading: boolean;
    loadingMore: boolean;
    error: string;
    /** A new card arrived while the reader was paging; offer a reload instead of moving them. */
    refreshAvailable: boolean;
    /** The filter the rows on screen were loaded with. */
    appliedFilter: F;
    reload: (filter: F) => void;
    loadMore: () => void;
    /** Insert or replace one realtime card without refetching the list. */
    upsertItem: (item: T) => void;
    /** Patch one existing card in place. */
    updateItem: (key: string, updater: (item: T) => T) => void;
    /** Drop one card, e.g. when it became skipped or no longer matches the filter. */
    removeItem: (key: string) => void;
    retryFailed: () => void;
}

/**
 * The fetch, pagination, and stale-response handling the message and moderation
 * lists both need.
 *
 * It replaces two hand-written copies of the same machinery. The invariants it
 * keeps: a superseded request can never overwrite a newer one, a failed load
 * remembers what to retry, and a realtime event never yanks a reader who has
 * scrolled into older pages.
 */
export function useCursorFeed<T, F, P extends CursorPage<T>>({
    initialItems,
    initialCursor,
    initialFilter,
    keyOf,
    compare,
    load,
    errorMessage,
}: CursorFeedOptions<T, F, P>): CursorFeed<T, F, P> {
    const [items, setItems] = useState<T[]>(initialItems);
    const [nextCursor, setNextCursor] = useState<string | null>(initialCursor);
    const [lastPage, setLastPage] = useState<P | null>(null);
    const [appliedFilter, setAppliedFilter] = useState<F>(initialFilter);
    const [loading, setLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState('');
    const [refreshAvailable, setRefreshAvailable] = useState(false);

    const requestRef = useRef<AbortController | null>(null);
    const requestNumber = useRef(0);
    const hasOlderPages = useRef(false);
    const filterRef = useRef<F>(initialFilter);
    const displayedFilterRef = useRef<F>(initialFilter);
    const failedRequest = useRef<{ filter: F; cursor?: string } | null>(null);
    const loadRef = useRef(load);
    loadRef.current = load;
    const keyOfRef = useRef(keyOf);
    keyOfRef.current = keyOf;
    const compareRef = useRef(compare);
    compareRef.current = compare;
    const itemsRef = useRef(items);
    itemsRef.current = items;

    useEffect(() => () => requestRef.current?.abort(), []);

    const request = useCallback(
        async (filter: F, cursor?: string) => {
            requestRef.current?.abort();
            const controller = new AbortController();
            requestRef.current = controller;
            const number = ++requestNumber.current;
            setLoading(true);
            setLoadingMore(Boolean(cursor));
            setError('');
            failedRequest.current = null;
            if (!cursor) setRefreshAvailable(false);

            try {
                const page = await loadRef.current(filter, cursor, controller.signal);
                if (number !== requestNumber.current) return;
                setItems((previous) =>
                    cursor
                        ? [
                              ...new Map(
                                  [...previous, ...page.items].map((item) => [keyOfRef.current(item), item]),
                              ).values(),
                          ]
                        : page.items,
                );
                setNextCursor(page.nextCursor);
                setLastPage(page);
                setAppliedFilter(filter);
                displayedFilterRef.current = filter;
                hasOlderPages.current = Boolean(cursor);
            } catch (cause) {
                if (!controller.signal.aborted && number === requestNumber.current) {
                    failedRequest.current = { filter, cursor };
                    setError(cause instanceof Error ? cause.message : errorMessage);
                }
            } finally {
                if (number === requestNumber.current) {
                    requestRef.current = null;
                    setLoading(false);
                    setLoadingMore(false);
                }
            }
        },
        [errorMessage],
    );

    const reload = useCallback(
        (filter: F) => {
            filterRef.current = filter;
            void request(filter);
        },
        [request],
    );

    const loadMore = useCallback(() => {
        if (!nextCursor || requestRef.current) return;
        void request(displayedFilterRef.current, nextCursor);
    }, [nextCursor, request]);

    const upsertItem = useCallback((item: T) => {
        const key = keyOfRef.current(item);
        const exists = itemsRef.current.some((existing) => keyOfRef.current(existing) === key);
        if (!exists && hasOlderPages.current) {
            setRefreshAvailable(true);
            return;
        }
        setItems((previous) => upsertSorted(previous, item, keyOfRef.current, compareRef.current ?? (() => 0)));
    }, []);

    const updateItem = useCallback((key: string, updater: (item: T) => T) => {
        setItems((previous) => previous.map((item) => (keyOfRef.current(item) === key ? updater(item) : item)));
    }, []);

    const removeItem = useCallback((key: string) => {
        setItems((previous) => previous.filter((item) => keyOfRef.current(item) !== key));
    }, []);

    const retryFailed = useCallback(() => {
        const failed = failedRequest.current;
        if (failed) void request(failed.filter, failed.cursor);
    }, [request]);

    return {
        items,
        nextCursor,
        lastPage,
        loading,
        loadingMore,
        error,
        refreshAvailable,
        appliedFilter,
        reload,
        loadMore,
        upsertItem,
        updateItem,
        removeItem,
        retryFailed,
    };
}
