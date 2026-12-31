import type { ReactNode } from 'react';

/** StatusDot: 10px solid dot for status semantics. Never flooded fills. */
export function StatusDot({
    tone = 'muted',
    className,
}: {
    tone?: 'ok' | 'warn' | 'danger' | 'info' | 'muted';
    className?: string;
}) {
    return <span className={`status-dot status-${tone} ${className ?? ''}`} aria-hidden="true" />;
}

/** StatusEdge: 2px leading edge for status on interactive components. */
export function StatusEdge({
    tone = 'muted',
    className,
}: {
    tone?: 'ok' | 'warn' | 'danger' | 'info' | 'muted';
    className?: string;
}) {
    return <span className={`status-edge status-edge-${tone} ${className ?? ''}`} aria-hidden="true" />;
}

/** VerdictChip: status chip with dot + word, color never sole carrier. */
export function VerdictChip({ status, label }: { status: 'ok' | 'warn' | 'danger' | 'info'; label: ReactNode }) {
    return (
        <span className="verdict-chip" aria-hidden="true">
            <StatusDot tone={status} />
            <span className="verdict-chip-word">{label}</span>
        </span>
    );
}

/** ActionChip: square chip for filter tabs / actions, aria-pressed. */
export function ActionChip({
    children,
    pressed,
    onClick,
}: {
    children: ReactNode;
    pressed?: boolean;
    onClick?: () => void;
}) {
    return (
        <button
            type="button"
            className={`action-chip ${pressed ? 'action-chip-pressed' : ''}`}
            aria-pressed={pressed ?? false}
            onClick={onClick}
        >
            {children}
        </button>
    );
}
