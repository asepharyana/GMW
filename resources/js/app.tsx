import '../css/app.css';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import { createInertiaApp, router } from '@inertiajs/react';
import { configureEcho } from '@laravel/echo-react';
import type { ComponentType } from 'react';
import { Shell } from '@/layouts/Shell';
import { DEFAULT_LOCALE, isLocale, type Locale } from '@/lib/i18n';
import { loadDictionary } from '@/lib/i18n/dictionaries';
import { I18nProvider } from '@/lib/i18n/provider';

function configureReverbEcho() {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        configureEcho({ broadcaster: 'reverb', namespace: false });
        return;
    }

    let sharedReverb: { key?: string; host?: string; port?: number; scheme?: string } = {};
    try {
        const rawPage =
            document.querySelector('script[data-page="app"][type="application/json"]')?.textContent ||
            document.getElementById('app')?.dataset.page;
        if (rawPage) {
            const parsed = JSON.parse(rawPage);
            sharedReverb = parsed?.props?.reverb ?? {};
        }
    } catch {
        // fallback to defaults
    }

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

/**
 * The locale the server rendered this document in.
 *
 * Read from the embedded page props, the same place Echo reads `reverb` from.
 * The server also writes it into `<html lang>`, so a mismatch between the two
 * would show up as untranslated text in a correctly-tagged document.
 */
function resolvedLocale(): Locale {
    try {
        const rawPage =
            document.querySelector('script[data-page="app"][type="application/json"]')?.textContent ||
            document.getElementById('app')?.dataset.page;
        if (rawPage) {
            const parsed = JSON.parse(rawPage);
            const value = parsed?.props?.locale;
            if (isLocale(value)) return value;
        }
    } catch {
        // fall through to the default below
    }
    return DEFAULT_LOCALE;
}

const locale = resolvedLocale();
// Load the one dictionary this document needs before mounting. SSR is off in
// this app (INERTIA_SSR defaults to false and there is no `bootstrap/ssr`
// bundle), so the first render is client-side and waiting here cannot cause a
// hydration mismatch — it only avoids mounting the UI with the wrong language.
const dictionary = await loadDictionary(locale);

configureReverbEcho();

void createInertiaApp({
    serverHead: true,
    progress: {
        color: '#3df2b2',
    },
    /**
     * Wrap each page rather than the whole app.
     *
     * `withApp` renders outside the Inertia component, so a layout placed there
     * cannot call `usePage()` — it throws "usePage must be used within the
     * Inertia component" and nothing mounts at all. Wrapping inside `resolve`
     * puts the shell where the page context exists, and because every page
     * resolves through here, no page can forget it.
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
            return function PageWithShell(props: Record<string, unknown>) {
                return (
                    <I18nProvider locale={locale} dictionary={dictionary}>
                        <Shell>
                            <Page {...props} />
                        </Shell>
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
