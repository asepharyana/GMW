import { useEffect, useRef, type ReactNode } from 'react';

/** FocusScope: focus trap/restore primitive for Conduit dialog and ChapterDrawer. */
export interface FocusScopeProps {
    containerRef: React.RefObject<HTMLElement | null>;
    restoreRef: React.RefObject<HTMLElement | null>;
    active: boolean;
    onEscape: () => void;
    children: ReactNode;
}

/** Trap focus inside containerRef while active, restore to restoreRef on close. */
export function FocusScope({ containerRef, restoreRef, active, onEscape, children }: FocusScopeProps) {
    const previousFocus = useRef<HTMLElement | null>(null);

    useEffect(() => {
        if (!active) return;

        previousFocus.current = document.activeElement as HTMLElement | null;

        const container = containerRef.current;
        if (!container) return;

        // Trap: capture focus inside
        const focusables = container.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length) {
            (focusables[0] as HTMLElement).focus();
        }

        // Capture container before the closure so TS keeps it narrowed.
        const trapContainer = container;

        function handleKey(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                onEscape();
            }
            if (event.key !== 'Tab') return;
            const focusablesList = trapContainer.querySelectorAll<HTMLElement>(
                'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
            );
            if (!focusablesList.length) return;
            const first = focusablesList[0];
            const last = focusablesList[focusablesList.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }

        document.addEventListener('keydown', handleKey);
        return () => {
            document.removeEventListener('keydown', handleKey);
            // Restore focus
            restoreRef.current?.focus?.();
            previousFocus.current?.focus?.();
        };
    }, [active, onEscape, containerRef, restoreRef]);

    return <>{children}</>;
}
