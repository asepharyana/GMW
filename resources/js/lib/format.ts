import { useMemo } from 'react';
import { intlLocale, type Locale } from '@/lib/i18n';
import { useI18n } from '@/lib/i18n/provider';

/**
 * Locale-aware number and date formatting.
 *
 * The formatters are cached per locale because constructing `Intl` formatters
 * is expensive and the pages call these once per rendered row.
 */
const numberFormatters = new Map<string, Intl.NumberFormat>();
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const dayFormatters = new Map<string, Intl.DateTimeFormat>();
const longDayFormatters = new Map<string, Intl.DateTimeFormat>();

function cached<T>(cache: Map<string, T>, key: string, build: () => T): T {
    const existing = cache.get(key);
    if (existing) return existing;
    const created = build();
    cache.set(key, created);
    return created;
}

function documentLocale(): Locale {
    if (typeof document === 'undefined') return 'id';
    return document.documentElement.lang.startsWith('en') ? 'en' : 'id';
}

/** A full day heading for a record's local calendar day, e.g. "Senin, 14 Desember 2026". */
export function formatLongDay(epochMs: number, locale?: Locale): string {
    const tag = intlLocale(locale ?? documentLocale());
    const formatter = cached(
        longDayFormatters,
        tag,
        () =>
            new Intl.DateTimeFormat(tag, {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                year: 'numeric',
            }),
    );
    return formatter.format(new Date(epochMs));
}

export interface Formatters {
    formatNumber: (value: number | null | undefined) => string;
    formatDateTime: (epochMs: number | null | undefined) => string;
    /** A short day label for a `YYYY-MM-DD` bucket, in the guild's timezone. */
    formatDay: (day: string) => string;
    /** A full day heading for a record's local calendar day. */
    formatLongDay: (epochMs: number) => string;
}

export function createFormatters(locale: Locale): Formatters {
    const tag = intlLocale(locale);
    const number = cached(numberFormatters, tag, () => new Intl.NumberFormat(tag));
    const dateTime = cached(
        dateTimeFormatters,
        tag,
        () => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }),
    );
    // Buckets are guild days in Asia/Jakarta, so the label is rendered in that
    // zone regardless of where the reader's browser is. Noon avoids the label
    // slipping to the previous day for negative UTC offsets.
    const day = cached(
        dayFormatters,
        tag,
        () => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' }),
    );

    return {
        formatNumber: (value) => number.format(value ?? 0),
        formatDateTime: (epochMs) => (epochMs ? dateTime.format(new Date(epochMs)) : '—'),
        formatDay: (value) => day.format(new Date(`${value}T12:00:00+07:00`)),
        formatLongDay: (epochMs) => formatLongDay(epochMs, locale),
    };
}

/** The formatters for the page's current language. */
export function useFormatters(): Formatters {
    const { locale } = useI18n();
    return useMemo(() => createFormatters(locale), [locale]);
}
