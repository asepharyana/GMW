import '../css/app.css';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import { createInertiaApp, router } from '@inertiajs/react';
import { configureEcho } from '@laravel/echo-react';
import type { ComponentType } from 'react';
import { Shell } from '@/layouts/Shell';
import { StandaloneFrame } from '@/layouts/StandaloneFrame';
import { DEFAULT_LOCALE, isLocale, type Locale } from '@/lib/i18n';
import { loadDictionary } from '@/lib/i18n/dictionaries';
import { I18nProvider } from '@/lib/i18n/provider';

const STANDALONE_PAGES = new Set(['Error', 'Welcome']);

function configureReverbEcho() {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        configureEcho({ broadcaster: 'reverb', namespace: false });
        return;
    }

    const pageProps = embeddedPageProps();
    const sharedReverb: { key?: string; host?: string; port?: number; scheme?: string } = pageProps?.reverb ?? {};

    const isHttps = window.location.protocol === 'https:';
    const port = isHttps ? 443 : sharedReverb.port || 8080;

    configureEcho({
        broadcaster: 'reverb',
        namespace: false,
        key: sharedReverb.key || 'gmw-reverb-prod',
        wsHost: window.location.hostname || sharedReverb.host || '127.0.0.1',
        wsPort: port,
        wssPort: 443,
        forceTLS: isHttps,
        enabledTransports: ['ws', 'wss'],
    });
}

/** Props embedded by the server, read before Inertia mounts. */
function embeddedPageProps(): {
    locale?: unknown;
    reverb?: { key?: string; host?: string; port?: number; scheme?: string };
} | null {
    try {
        const rawPage =
            document.querySelector('script[data-page="app"][type="application/json"]')?.textContent ||
            document.getElementById('app')?.dataset.page;
        if (!rawPage) return null;
        return JSON.parse(rawPage)?.props ?? null;
    } catch {
        return null;
    }
}

/**
 * The locale the server rendered this document in.
 *
 * The server also writes it into `<html lang>`, so a mismatch between the two
 * would show up as untranslated text in a correctly-tagged document.
 */
function resolvedLocale(): Locale {
    const value = embeddedPageProps()?.locale;
    return isLocale(value) ? value : DEFAULT_LOCALE;
}

/** The progress bar follows the active theme's signal-mint token. */
function progressColor(): string {
    if (typeof window === 'undefined') return 'currentColor';
    return getComputedStyle(document.documentElement).getPropertyValue('--n-brand').trim() || 'currentColor';
}

const locale = resolvedLocale();
// Load the one dictionary this document needs before mounting. SSR is off in
// this app, so the first render is client-side and waiting here cannot cause a
// hydration mismatch — it only avoids mounting the UI with the wrong language.
const dictionary = await loadDictionary(locale);

configureReverbEcho();

void createInertiaApp({
    serverHead: true,
    progress: {
        color: progressColor(),
    },
    /**
     * Wrap each page rather than the whole app.
     *
     * `withApp` renders outside the Inertia component, so a layout placed there
     * cannot call `usePage()`. Wrapping inside `resolve` puts the shell where
     * the page context exists, and because every page resolves through here,
     * no page can forget it.
     */
    resolve(name) {
        const pages = import.meta.glob('./pages/*.tsx') as Record<
            string,
            () => Promise<{ default: ComponentType<Record<string, unknown>> }>
        >;
        const load = pages[`./pages/${name}.tsx`];
        if (!load) throw new Error(`Page not found: ${name}`);

        // Each page stays its own chunk: wrapping in the shell does not require
        // importing every page into the entry bundle.
        return load().then((module) => {
            const Page = module.default;
            return function ResolvedPage(props: Record<string, unknown>) {
                return (
                    <I18nProvider locale={locale} dictionary={dictionary}>
                        {STANDALONE_PAGES.has(name) ? (
                            <StandaloneFrame>
                                <Page {...props} />
                            </StandaloneFrame>
                        ) : (
                            <Shell>
                                <Page {...props} />
                            </Shell>
                        )}
                    </I18nProvider>
                );
            };
        });
    },
});

if (import.meta.env.DEV && typeof document !== 'undefined') {
    document.addEventListener('laravel:restarted', (event) => {
        event.preventDefault();
        router.reload();
    });
}
