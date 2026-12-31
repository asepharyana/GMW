import type { ReactNode } from 'react';

/** Kicker: micro label above a section head. */
export function Kicker({ children }: { children: ReactNode }) {
    return <span className="ui-kicker">{children}</span>;
}

/** ChapterHead: poster-scale section heading (Fraunces display). */
export function ChapterHead({ children, id }: { children: ReactNode; id?: string }) {
    return (
        <h2 className="ui-chapter-head" id={id}>
            {children}
        </h2>
    );
}

/** Readout: poster-scale primary figure (largest number on the page). */
export function Readout({ children, label }: { children: ReactNode; label?: ReactNode }) {
    return (
        <div className="ui-readout">
            {label && <span className="ui-readout-label">{label}</span>}
            <span className="ui-readout-value">{children}</span>
        </div>
    );
}

/** Tally: outlined secondary figure (one number filled, one outlined — no tie). */
export function Tally({ children }: { children: ReactNode }) {
    return <span className="ui-tally">{children}</span>;
}

/** Folio: micro folio number / kicker label (JetBrains Mono, uppercase, tracked). */
export function Folio({ children }: { children: ReactNode }) {
    return <span className="ui-folio">{children}</span>;
}

/** WireLabel: micro label on a wire row (JetBrains Mono). */
export function WireLabel({ children }: { children: ReactNode }) {
    return <span className="ui-wire-label">{children}</span>;
}
