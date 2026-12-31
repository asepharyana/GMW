import { useEffect, useRef, type ReactNode } from 'react';

/** LiveRegion: polite/assertive announcer for status changes. */
export function LiveRegion({ children, polite = true }: { children: ReactNode; polite?: boolean }) {
    const ref = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!ref.current) return;
        ref.current.setAttribute('aria-live', polite ? 'polite' : 'assertive');
        ref.current.setAttribute('aria-atomic', 'true');
        ref.current.className = 'live-region';
    }, [polite]);

    return (
        <div ref={ref} className="live-region" aria-live={polite ? 'polite' : 'assertive'} aria-atomic="true">
            {children}
        </div>
    );
}
