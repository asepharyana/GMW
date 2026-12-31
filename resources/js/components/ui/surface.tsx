import type { ReactNode } from 'react';

/** Band: full-bleed horizontal section with clamped inline padding. */
export function Band({ children, className }: { children: ReactNode; className?: string }) {
    return <section className={`band ${className ?? ''}`}>{children}</section>;
}

/** Rule: 2px section divider between bands. */
export function Rule({ className }: { className?: string }) {
    return <hr className={`rule ${className ?? ''}`} aria-hidden="true" />;
}

/** Hairline: 1px decorative divider. */
export function Hairline({ className }: { className?: string }) {
    return <hr className={`hairline ${className ?? ''}`} aria-hidden="true" />;
}

/** Margin: left folio column (desktop only), fixed 16rem. */
export function Margin({ children }: { children: ReactNode }) {
    return <aside className="margin">{children}</aside>;
}

/** Well: raised panel, surface step from ground. */
export function Well({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={`well ${className ?? ''}`}>{children}</div>;
}
