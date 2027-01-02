import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Debounce a loader and never run two copies at once.
 *
 * A burst of realtime events schedules one run; an event arriving while a run
 * is in flight queues exactly one follow-up after it finishes. The caller owns
 * error reporting inside `run`, so a failure is surfaced in its own banner
 * rather than swallowed here.
 */
export function useCoalescedLoader(run: (signal: AbortSignal) => Promise<void>, delayMs = 250) {
    const [loading, setLoading] = useState(false);
    const runRef = useRef(run);
    runRef.current = run;

    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const inFlightRef = useRef(false);
    const queuedRef = useRef(false);
    const controllerRef = useRef<AbortController | null>(null);
    const mountedRef = useRef(true);
    const fireRef = useRef<() => void>(() => {});

    fireRef.current = () => {
        if (!mountedRef.current) return;
        if (inFlightRef.current) {
            queuedRef.current = true;
            return;
        }
        inFlightRef.current = true;
        setLoading(true);
        const controller = new AbortController();
        controllerRef.current = controller;
        void runRef
            .current(controller.signal)
            .catch(() => {
                // The caller reports the failure in its own UI state.
            })
            .finally(() => {
                if (controllerRef.current === controller) controllerRef.current = null;
                inFlightRef.current = false;
                if (mountedRef.current && queuedRef.current) {
                    queuedRef.current = false;
                    fireRef.current();
                } else if (mountedRef.current) {
                    setLoading(false);
                }
            });
    };

    const schedule = useCallback(() => {
        if (!mountedRef.current) return;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            fireRef.current();
        }, delayMs);
    }, [delayMs]);

    const runNow = useCallback(() => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        fireRef.current();
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (timerRef.current !== null) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }
            controllerRef.current?.abort();
        };
    }, []);

    return { schedule, runNow, loading };
}
