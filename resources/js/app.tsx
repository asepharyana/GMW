import '../css/app.css';
import '@fontsource-variable/manrope';
import '@fontsource-variable/jetbrains-mono';
import { createInertiaApp, router } from '@inertiajs/react';
import { configureEcho } from '@laravel/echo-react';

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

configureReverbEcho();

void createInertiaApp({
    serverHead: true,
    progress: {
        color: '#147d64',
    },
});

if (import.meta.env.DEV && typeof document !== 'undefined') {
    document.addEventListener('laravel:restarted', (event) => {
        event.preventDefault();
        router.reload();
    });
}
