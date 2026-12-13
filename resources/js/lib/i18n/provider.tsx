import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { createTranslator, type Dictionary, type Locale, type Translator } from '@/lib/i18n';

const I18nContext = createContext<Translator | null>(null);

/**
 * Provides the translator for the locale the server resolved from the cookie.
 *
 * `locale` and `dictionary` come from the boot step, which loads exactly the
 * one language the document will render, so the hydrated client and the
 * server-sent `<html lang>` agree and no second dictionary ships.
 */
export function I18nProvider({
    locale,
    dictionary,
    children,
}: {
    locale: Locale;
    dictionary: Dictionary;
    children: ReactNode;
}) {
    const translator = useMemo(() => createTranslator(locale, dictionary), [locale, dictionary]);
    return <I18nContext.Provider value={translator}>{children}</I18nContext.Provider>;
}

/**
 * The translator for the current page.
 *
 * Throws when used outside the provider instead of silently returning the
 * default language: a component that forgot the provider would otherwise render
 * untranslated text that looks correct in the default locale and wrong in every
 * other, which is the bug this whole layer exists to prevent.
 */
export function useI18n(): Translator {
    const translator = useContext(I18nContext);
    if (!translator) throw new Error('useI18n must be used inside <I18nProvider>');
    return translator;
}
