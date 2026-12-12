export interface INavItem {
    href: string;
    label: string;
    shortLabel: string;
    description: string;
    order: number;
}

export const navItems: readonly INavItem[] = [
    {
        href: '/dashboard',
        label: 'Overview',
        shortLabel: 'Home',
        description: 'Community at a glance',
        order: 1,
    },
    {
        href: '/messages',
        label: 'Messages',
        shortLabel: 'Messages',
        description: 'The conversation archive',
        order: 2,
    },
    {
        href: '/moderation',
        label: 'Moderation',
        shortLabel: 'Moderation',
        description: 'Decisions & enforcement',
        order: 3,
    },
] as const;

export const DEFAULT_ROUTE = '/dashboard';

export function activeNavItem(pathname: string): INavItem | null {
    const normalized = pathname.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    return navItems.find((item) => item.href === normalized) ?? null;
}
