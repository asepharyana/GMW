import { useEffect } from 'react';

const LOCK_CLASS = 'is-scroll-locked';
let locks = 0;

function sync() {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle(LOCK_CLASS, locks > 0);
}

/**
 * Lock page scrolling while an overlay (drawer or assistant dialog) is open.
 * Reference-counted so two simultaneous overlays never unlock each other.
 */
export function useScrollLock(active: boolean) {
    useEffect(() => {
        if (!active) return;
        locks += 1;
        sync();
        return () => {
            locks = Math.max(0, locks - 1);
            sync();
        };
    }, [active]);
}
