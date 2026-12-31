import { type ChangeEvent } from 'react';
import { SUPPORTED_LOCALES, type Locale } from '@/lib/i18n';
import { useI18n } from '@/lib/i18n/provider';

/**
 * Switch the interface language.
 *
 * A plain form post, not a fetch: the server sets the cookie and redirects back
 * to this page, so the whole document — including `<html lang>` and every
 * server-rendered prop — is rebuilt in the new language.
 */
export function LanguageSwitcher({
    locale,
    path,
    csrfToken,
    id = 'gmw-locale',
    className = '',
}: {
    locale: Locale;
    path: string;
    csrfToken: string;
    id?: string;
    className?: string;
}) {
    const { t } = useI18n();

    if (SUPPORTED_LOCALES.length < 2) return null;

    function handleChange(event: ChangeEvent<HTMLSelectElement>) {
        event.currentTarget.form?.requestSubmit();
    }

    return (
        <form method="post" action="/locale" className={`language-switcher ${className}`.trim()}>
            <input type="hidden" name="_token" value={csrfToken} />
            <input type="hidden" name="redirect" value={path} />
            <label className="sr-only" htmlFor={id}>
                {t('language.label')}
            </label>
            <span className="language-caption hidden md:inline" aria-hidden="true">
                {t('language.label')}
            </span>
            <select id={id} name="locale" defaultValue={locale} onChange={handleChange}>
                {SUPPORTED_LOCALES.map((code) => (
                    <option key={code} value={code}>
                        {t(`language.${code}`)}
                    </option>
                ))}
            </select>
            <button type="submit" className="sr-only">
                {t('language.apply')}
            </button>
            <noscript>
                <button type="submit" className="button button-secondary">
                    {t('language.apply')}
                </button>
            </noscript>
        </form>
    );
}
