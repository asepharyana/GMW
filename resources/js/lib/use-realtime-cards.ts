import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMessageCard, type MessageCard } from '@/lib/message-cards';
import { type MessageEventKind, useMessageEvents } from '@/lib/realtime-events';

interface RealtimeCardsOptions {
    /** Called with the fresh card, or `null` when the message should leave the list. */
    onCard: (id: string, card: MessageCard | null) => void;
    /** Optimistic patch before the card refetch lands. */
    onDeleted?: (id: string, deletedAt: number) => void;
    /** Called for every event so a page can refresh its summary readouts. */
    onEvent?: (kind: MessageEventKind) => void;
    onError?: (message: string) => void;
    onRecover?: () => void;
    errorMessage: string;
}

const MAX_ATTEMPTS = 3;

/**
 * Coalesce realtime events into per-card refetches.
 *
 * A new message event only names the affected id, so the page fetches that one
 * card and patches its list instead of reloading the whole feed. Bursts of
 * events for the same id collapse into a single request, and a transient
 * failure is retried before the page is told the sync failed.
 */
export function useRealtimeCards(options: RealtimeCardsOptions) {
    const [loading, setLoading] = useState(false);
    const optionsRef = useRef(options);
    optionsRef.current = options;

    const pendingRef = useRef(new Set<string>());
    const failedRef = useRef(new Set<string>());
    const attemptsRef = useRef(new Map<string, number>());
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const controllersRef = useRef(new Set<AbortController>());
    const mountedRef = useRef(true);

    const flushRef = useRef<() => Promise<void>>(async () => {});
    const scheduleRef = useRef<(delayMs?: number) => void>(() => {});

    scheduleRef.current = (delayMs = 180) => {
        if (!mountedRef.current) return;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            void flushRef.current();
        }, delayMs);
    };

    flushRef.current = async () => {
        if (!mountedRef.current) return;
        const ids = Array.from(pendingRef.current);
        pendingRef.current.clear();
        if (ids.length === 0) return;
        setLoading(true);

        await Promise.all(
            ids.map(async (id) => {
                const controller = new AbortController();
                controllersRef.current.add(controller);
                try {
                    const card = await fetchMessageCard(id, controller.signal);
                    if (!mountedRef.current || controller.signal.aborted) return;
                    attemptsRef.current.delete(id);
                    failedRef.current.delete(id);
                    optionsRef.current.onCard(id, card);
                    if (failedRef.current.size === 0) optionsRef.current.onRecover?.();
                } catch (cause) {
                    if (controller.signal.aborted || !mountedRef.current) return;
                    const attempt = (attemptsRef.current.get(id) ?? 0) + 1;
                    if (attempt < MAX_ATTEMPTS) {
                        attemptsRef.current.set(id, attempt);
                        pendingRef.current.add(id);
                        scheduleRef.current(500 * attempt);
                    } else {
                        attemptsRef.current.delete(id);
                        failedRef.current.add(id);
                        optionsRef.current.onError?.(
                            cause instanceof Error ? cause.message : optionsRef.current.errorMessage,
                        );
                    }
                } finally {
                    controllersRef.current.delete(controller);
                    if (mountedRef.current && controllersRef.current.size === 0 && pendingRef.current.size === 0) {
                        setLoading(false);
                    }
                }
            }),
        );
    };

    const enqueue = useCallback((id: string | null | undefined) => {
        if (!id) return;
        pendingRef.current.add(id);
        scheduleRef.current();
    }, []);

    useMessageEvents({
        onCreated: (event) => {
            optionsRef.current.onEvent?.('created');
            enqueue(event.id);
        },
        onUpdated: (event) => {
            optionsRef.current.onEvent?.('updated');
            enqueue(event.id);
        },
        onDeleted: (event) => {
            optionsRef.current.onEvent?.('deleted');
            optionsRef.current.onDeleted?.(event.id, event.deleted_at);
            enqueue(event.id);
        },
        onAnalyzed: (event) => {
            optionsRef.current.onEvent?.('analyzed');
            enqueue(event.message_id);
        },
        onAction: (event) => {
            optionsRef.current.onEvent?.('action');
            enqueue(event.message_id);
        },
    });

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (timerRef.current !== null) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }
            controllersRef.current.forEach((controller) => controller.abort());
            controllersRef.current.clear();
        };
    }, []);

    const retry = useCallback(() => {
        if (failedRef.current.size === 0) return;
        for (const id of failedRef.current) {
            pendingRef.current.add(id);
            attemptsRef.current.delete(id);
        }
        failedRef.current.clear();
        optionsRef.current.onRecover?.();
        scheduleRef.current(0);
    }, []);

    return { retry, loading };
}
