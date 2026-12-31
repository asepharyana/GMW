import { useCallback, useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';

export const THEME_KEY = 'gmw-theme';
const THEME_EVENT = 'gmw-theme-change';

const THEME_COLORS: Record<Theme, string> = {
    dark: '#05080d',
    light: '#eef2f6',
};

function documentTheme(): Theme {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function syncThemeDocument() {
    if (typeof document === 'undefined') return;
    const theme = documentTheme();
    const root = document.documentElement;
    if (root.style.colorScheme !== theme) root.style.colorScheme = theme;

    // Inertia's serverHead replaces <head> on every visit, restoring the
    // server's dark theme-color meta. Re-apply the client's active theme.
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta && meta.content !== THEME_COLORS[theme]) meta.content = THEME_COLORS[theme];
}

/** Apply a theme to the document without waiting for React to render. */
export function applyTheme(theme: Theme) {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = theme;
    syncThemeDocument();

    try {
        localStorage.setItem(THEME_KEY, theme);
    } catch {
        // Storage blocked: the theme still applies for this document.
    }
    window.dispatchEvent(new CustomEvent<Theme>(THEME_EVENT, { detail: theme }));
}

/**
 * The active theme and the setter used by every theme control.
 *
 * The boot script in `app.html` sets `data-theme` before first paint, so the
 * initial state comes from the document rather than a React effect.
 */
export function useTheme() {
    const [theme, setThemeState] = useState<Theme>(documentTheme);

    useEffect(() => {
        syncThemeDocument();
        const observer = new MutationObserver(syncThemeDocument);
        observer.observe(document.head, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['content', 'name'],
        });
        const sync = () => setThemeState(documentTheme());
        window.addEventListener(THEME_EVENT, sync);
        window.addEventListener('storage', sync);
        return () => {
            observer.disconnect();
            window.removeEventListener(THEME_EVENT, sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    const setTheme = useCallback((next: Theme) => applyTheme(next), []);
    const toggleTheme = useCallback(() => {
        applyTheme(documentTheme() === 'dark' ? 'light' : 'dark');
    }, []);

    return { theme, setTheme, toggleTheme };
}
