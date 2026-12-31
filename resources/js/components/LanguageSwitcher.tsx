import { Check, Languages } from 'lucide-react';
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

    if (SUPPORTED_LOCALES.length < 2) return null;

    return (
        <form method="post" action="/locale" className="language-switcher">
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
                className="language-submit"
                aria-label={t('language.apply')}
                title={t('language.apply')}
            >
                <Check size={14} aria-hidden />
            </button>
        </form>
    );
}
