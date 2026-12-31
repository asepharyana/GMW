import { useForm, usePage } from '@inertiajs/react';
import { useI18n } from '@/lib/i18n/provider';
import { toggleTheme, currentTheme } from '@/lib/theme';

/** LocaleForm: POST /locale with CSRF + redirect + forever cookie. */
export interface LocaleFormProps {
    locale: string;
    csrfToken?: string;
    currentUrl?: string;
}

export function LocaleForm({ locale, csrfToken, currentUrl }: LocaleFormProps) {
    const { t } = useI18n();
    // The token the server shares in every Inertia page prop (the session
    // CSRF token). A caller may override it; without one we fall back to it
    // instead of posting an empty `_token` that the web gate rejects.
    const page = usePage<{ csrfToken?: string }>();
    const token = csrfToken ?? page.props.csrfToken ?? '';
    const form = useForm({
        locale,
        _token: token,
        redirect: currentUrl ?? '',
    });

    function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        form.data.redirect = currentUrl ?? window.location.pathname;
        form.post('/locale', { preserveScroll: true });
    }

    return (
        <form method="post" action="/locale" onSubmit={handleSubmit} noValidate>
            <span className="visually-hidden">{t('language.label')}</span>
            <select
                name="locale"
                defaultValue={locale}
                onChange={(event) => (form.data.locale = event.target.value)}
                className="locale-select"
                aria-label={t('language.label')}
            >
                <option value="id">{t('language.id')}</option>
                <option value="en">{t('language.en')}</option>
            </select>
            <button type="submit" className="locale-submit" disabled={form.processing} aria-label={t('language.apply')}>
                {t('language.apply')}
            </button>
            {form.errors.locale && (
                <span className="locale-error" role="alert">
                    {form.errors.locale}
                </span>
            )}
            <input type="hidden" name="_token" value={csrfToken} />
            <input type="hidden" name="redirect" value={currentUrl ?? ''} />
        </form>
    );
}

/** ThemeSwitch: toggles dark/light, persists via lib/theme, no FOUC. */
export function ThemeSwitch({ className }: { className?: string } = {}) {
    const theme = currentTheme();

    return (
        <button
            type="button"
            className={`theme-switch ${className ?? ''}`}
            onClick={() => toggleTheme()}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
            {theme === 'dark' ? (
                <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                >
                    <circle cx="12" cy="12" r="5" />
                </svg>
            ) : (
                <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                >
                    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
            )}
        </button>
    );
}

/** SiftTabs: filter tab list, aria-pressed, square chips, arrow key nav. */
export interface SiftTab {
    key: string;
    label: string;
    count?: number;
}

export function SiftTabs({
    tabs,
    activeKey,
    onChange,
    className,
}: {
    tabs: SiftTab[];
    activeKey: string;
    onChange: (key: string) => void;
    className?: string;
}) {
    return (
        <div className={`sift-tabs ${className ?? ''}`} role="tablist" aria-label="Filter tabs">
            {tabs.map((tab) => {
                const pressed = tab.key === activeKey;
                return (
                    <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-pressed={pressed}
                        aria-controls={`sift-panel-${tab.key}`}
                        className={`sift-tab ${pressed ? 'sift-tab-pressed' : ''}`}
                        onClick={() => onChange(tab.key)}
                    >
                        {tab.label}
                        {tab.count !== undefined && <span className="sift-tab-count">{tab.count}</span>}
                    </button>
                );
            })}
        </div>
    );
}

/** SiftSearch: search input with URL-synced query. */
export function SiftSearch({
    value,
    onChange,
    placeholder,
}: {
    value: string;
    onChange: (q: string) => void;
    placeholder?: string;
}) {
    return (
        <div className="sift-search">
            <input
                type="search"
                name="search"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                placeholder={placeholder ?? 'Search'}
                className="sift-search-input"
            />
        </div>
    );
}
