import type { MessageKey } from './id';

/**
 * One language's strings, complete for every key.
 *
 * `en.ts` is typed against `id.ts`'s keys, so a key added to Indonesian fails to
 * compile until English has it too.
 */
export type Dictionary = Record<MessageKey, string>;

/**
 * Load the strings for one language.
 *
 * The imports are dynamic so Vite emits a chunk per dictionary and the browser
 * fetches only the language it is about to render. Switching language is a full
 * page load (the server sets the cookie and redirects), so a document never
 * needs a second dictionary — shipping both would put ~30 kB of unused strings
 * on every visit.
 *
 * The switch is exhaustive: adding a variant to `Locale` fails to compile here
 * until its dictionary is wired up.
 */
export async function loadDictionary(locale: import('../locales').Locale): Promise<Dictionary> {
    switch (locale) {
        case 'id':
            return (await import('./id')).id;
        case 'en':
            return (await import('./en')).en;
    }
}
