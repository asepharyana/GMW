import type { Dictionary } from './dictionaries';
import type { MessageKey } from './dictionaries/id';
import { intlLocale, type Locale } from './locales';

export type { Dictionary };
export type { MessageKey };
export { DEFAULT_LOCALE, intlLocale, isLocale, SUPPORTED_LOCALES, type Locale } from './locales';

/**
 * The base name of a count-aware key: `messages.retained` for
 * `messages.retained_one` / `messages.retained_other`.
 *
 * `tn()` takes this, not a `MessageKey`, so passing a key with no plural forms
 * is a compile error rather than a silent fallback to the singular string.
 */
export type PluralKey = MessageKey extends infer K ? (K extends `${infer Base}_other` ? Base : never) : never;

export type TranslateValues = Record<string, string | number>;

/**
 * Replace `{name}` placeholders.
 *
 * A placeholder with no matching value is left verbatim rather than replaced
 * with an empty string, so a missing value shows up as `{count}` in the UI
 * instead of silently rendering "0 messages" or a bare gap.
 */
function interpolate(template: string, values?: TranslateValues): string {
    if (!values) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
        const value = values[name];
        return value === undefined ? match : String(value);
    });
}

/** Pick `key_one` or `key_other` for `count` in this language's plural rules. */
function pluralKey(locale: Locale, key: PluralKey, count: number, dictionary: Dictionary): MessageKey {
    const category = new Intl.PluralRules(intlLocale(locale)).select(count);
    const candidate = `${key}_${category}` as MessageKey;
    return candidate in dictionary ? candidate : (`${key}_other` as MessageKey);
}

export interface Translator {
    locale: Locale;
    /** Translate `key`, with `{name}` placeholders filled from `values`. */
    t: (key: MessageKey, values?: TranslateValues) => string;
    /** Translate a count-aware key, choosing the plural form for `count`. */
    tn: (key: PluralKey, count: number, values?: TranslateValues) => string;
}

/**
 * Build the translator for one language from its loaded dictionary.
 *
 * The dictionary is passed in rather than imported here so that only the
 * language being rendered is fetched — see `dictionaries/index.ts`.
 */
export function createTranslator(locale: Locale, dictionary: Dictionary): Translator {
    return {
        locale,
        t(key, values) {
            return interpolate(dictionary[key], values);
        },
        tn(key, count, values) {
            return interpolate(dictionary[pluralKey(locale, key, count, dictionary)], { count, ...values });
        },
    };
}
