/**
 * Theme persistence helpers for Broadside Ledger.
 *
 * Theme is stored in localStorage under 'gmw-theme' with values 'dark' | 'light'.
 * The blocking inline boot script in resources/views/app.html reads this before
 * first paint to set data-theme and meta theme-color, preventing FOUC. This
 * module keeps the in-DOM attribute, meta tag, and localStorage in sync after
 * hydration.
 */

const THEME_KEY = 'gmw-theme';
const THEME_META_SELECTOR = 'meta[name="theme-color"]';

const GROUND_HEX: Record<'dark' | 'light', string> = {
    dark: '#0f0f0e',
    light: '#f5f3f0',
};

export type Theme = 'dark' | 'light';

/** Read the current theme from <html data-theme>, defaulting to dark. */
export function currentTheme(): Theme {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/** Persist theme to localStorage and apply to <html> + meta theme-color. */
export function setTheme(next: Theme): void {
    if (typeof document === 'undefined') return;

    document.documentElement.dataset.theme = next;

    const meta = document.querySelector(THEME_META_SELECTOR);
    if (meta) {
        meta.setAttribute('content', GROUND_HEX[next]);
    }

    try {
        localStorage.setItem(THEME_KEY, next);
    } catch {
        // Storage blocked: the theme still applies for this document.
    }
}

/** Toggle between dark and light, returning the new theme. */
export function toggleTheme(): Theme {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    setTheme(next);
    return next;
}

/** Read the stored theme preference without touching the DOM. */
export function storedTheme(): Theme | null {
    try {
        const value = localStorage.getItem(THEME_KEY);
        if (value === 'dark' || value === 'light') return value;
    } catch {
        // Storage blocked.
    }
    return null;
}
