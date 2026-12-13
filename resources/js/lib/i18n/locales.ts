/**
 * The languages this build ships, with no imports of their own.
 *
 * Kept separate from `./index` so the dictionary loader can name a `Locale`
 * without importing the module that loads dictionaries — that would be a cycle.
 *
 * This list must match `Locale::ALL` in `src/support/i18n.rs`; the server
 * validates the cookie against its own enum, so a language listed here but not
 * there would be silently rejected on switch.
 */

/** A locale this build ships a dictionary for. */
export type Locale = 'id' | 'en';

/** Every locale, in the order the switcher lists them. */
export const SUPPORTED_LOCALES: readonly Locale[] = ['id', 'en'] as const;

/** The locale used when the server sends nothing recognisable. */
export const DEFAULT_LOCALE: Locale = 'id';

export function isLocale(value: unknown): value is Locale {
    return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** The BCP 47 tag for `Intl`, so number and date formatting follow the language. */
export function intlLocale(locale: Locale): string {
    return locale === 'id' ? 'id-ID' : 'en-US';
}
