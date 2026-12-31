import { usePage } from '@inertiajs/react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Masthead } from '@/layouts/Masthead';
import { MarginNav } from '@/layouts/MarginNav';
import { SkipLink } from '@/components/a11y/SkipLink';
import { Conduit } from '@/components/dialog/Conduit';

const mobileQuery = '(max-width: 767px)';

function subscribeMobile(callback: () => void) {
    const media = window.matchMedia(mobileQuery);
    media.addEventListener('change', callback);
    return () => media.removeEventListener('change', callback);
}

function getMobileSnapshot() {
    return typeof window !== 'undefined' && window.matchMedia(mobileQuery).matches;
}

function getServerMobileSnapshot() {
    // Keep the off-screen navigation out of focus order until the viewport is known.
    return true;
}

export function LedgerShell({ children }: { children: ReactNode }) {
    const { url } = usePage<{ csrfToken?: string }>();
    const routePath = url.split(/[?#]/)[0];
    const isMobile = useSyncExternalStore(subscribeMobile, getMobileSnapshot, getServerMobileSnapshot);

    return (
        <div className="ledger-shell">
            <SkipLink />

            <Masthead activePath={routePath} />

            {!isMobile && <MarginNav activePath={routePath} />}

            <main id="main-content" tabIndex={-1}>
                {children}
            </main>

            <Conduit />
        </div>
    );
}
