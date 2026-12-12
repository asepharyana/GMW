import { useCallback, useEffect, useRef } from 'react';

/**
 * Coalesces rapid calls into a single trailing run.
 *
 * Realtime events arrive once per Discord message, so a burst of twenty
 * messages would otherwise trigger twenty identical reloads. The returned
 * function is stable, always runs the latest `callback`, and cancels its pending
 * timer on unmount.
 */
export function useDebouncedCallback(callback: () => void, delayMs = 250) {
    const callbackRef = useRef(callback);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        callbackRef.current = callback;
    }, [callback]);

    useEffect(
        () => () => {
            if (timerRef.current !== null) clearTimeout(timerRef.current);
        },
        [],
    );

    return useCallback(() => {
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            callbackRef.current();
        }, delayMs);
    }, [delayMs]);
}
