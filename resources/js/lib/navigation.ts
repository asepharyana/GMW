import type { MessageKey } from '@/lib/i18n';

export interface NavItem {
    href: string;
    /** Translation keys, resolved at render time so the rail follows the language. */
    labelKey: MessageKey;
    descriptionKey: MessageKey;
    order: number;
}

export const navItems: readonly NavItem[] = [
    {
        href: '/dashboard',
        labelKey: 'nav.dashboard.label',
        descriptionKey: 'nav.dashboard.description',
        order: 1,
    },
    {
        href: '/messages',
        labelKey: 'nav.messages.label',
        descriptionKey: 'nav.messages.description',
        order: 2,
    },
    {
        href: '/moderation',
        labelKey: 'nav.moderation.label',
        descriptionKey: 'nav.moderation.description',
        order: 3,
    },
] as const;

export const DEFAULT_ROUTE = '/dashboard';

/** Strip the query, hash, and trailing slash so `/messages?x=1` matches `/messages`. */
export function normalizePath(pathname: string): string {
    return pathname.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
}

export function activeNavItem(pathname: string): NavItem | null {
    const normalized = normalizePath(pathname);
    return navItems.find((item) => item.href === normalized) ?? null;
}
