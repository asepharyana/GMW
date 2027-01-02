import { Check, Languages } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/Loading';
import { SUPPORTED_LOCALES, type Locale } from '@/lib/i18n';
import { useI18n } from '@/lib/i18n/provider';

/**
 * Switch the interface language.
 *
 * A plain form post, not a fetch: the server sets the cookie and redirects back
 * to this page, so the whole document — including `<html lang>` and every
 * server-rendered prop — is rebuilt in the new language. A client-only swap
 * would leave the lang attribute and server-formatted values stale until the
 * next full load.
 *
 * The current path travels with the form so the visitor stays where they were;
 * the server rejects anything that is not a site-relative path. Submitting
 * explicitly (rather than on `change`) lets keyboard users browse options
 * without triggering a navigation on every arrow key.
 */
export function LanguageSwitcher({ locale, path, csrfToken }: { locale: Locale; path: string; csrfToken: string }) {
    const { t } = useI18n();
    const [submitting, setSubmitting] = useState(false);
    useEffect(() => {
        const reset = () => setSubmitting(false);
        window.addEventListener('pageshow', reset);
        return () => window.removeEventListener('pageshow', reset);
    }, []);

    if (SUPPORTED_LOCALES.length < 2) return null;

    return (
        <form
            method="post"
            action="/locale"
            className="language-switcher"
            aria-busy={submitting}
            onSubmit={(event) => {
                if (submitting) event.preventDefault();
                else setSubmitting(true);
            }}
        >
            <input type="hidden" name="_token" value={csrfToken} />
            <input type="hidden" name="redirect" value={path} />
            <Languages size={14} aria-hidden />
            <label className="visually-hidden" htmlFor="gmw-locale">
                {t('language.label')}
            </label>
            <select id="gmw-locale" name="locale" defaultValue={locale}>
                {SUPPORTED_LOCALES.map((code) => (
                    <option key={code} value={code}>
                        {t(`language.${code}`)}
                    </option>
                ))}
            </select>
            <button
                type="submit"
                disabled={submitting}
                className="language-submit"
                aria-label={submitting ? t('common.loadingPage') : t('language.apply')}
                title={t('language.apply')}
            >
                {submitting ? <Spinner size={14} /> : <Check size={14} aria-hidden />}
            </button>
        </form>
    );
}
