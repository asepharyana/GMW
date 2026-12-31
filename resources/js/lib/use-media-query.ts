import { useSyncExternalStore } from 'react';

/** Subscribe to one CSS media query with a stable server snapshot. */
export function useMediaQuery(query: string, serverMatches = false): boolean {
    return useSyncExternalStore(
        (callback) => {
            const media = window.matchMedia(query);
            media.addEventListener('change', callback);
            return () => media.removeEventListener('change', callback);
        },
        () => window.matchMedia(query).matches,
        () => serverMatches,
    );
}

/** True below the 768px mobile gate. Server snapshot is true so off-canvas controls stay inert. */
export function useIsMobile(): boolean {
    return useMediaQuery('(max-width: 767px)', true);
}

/** True below the 1024px desktop rail gate. */
export function useIsDrawer(): boolean {
    return useMediaQuery('(max-width: 1023px)', true);
}
