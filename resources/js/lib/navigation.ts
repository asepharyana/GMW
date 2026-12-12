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
        description: 'Moderation health, leaderboards, and activity',
        order: 1,
    },
    {
        href: '/messages',
        label: 'Messages',
        shortLabel: 'Msgs',
        description: 'Live message stream with verdict and queue state',
        order: 2,
    },
    {
        href: '/moderation',
        label: 'Moderation',
        shortLabel: 'Mod',
        description: 'Verdicts, enforcement actions, and coverage',
        order: 3,
    },
] as const;

export const DEFAULT_ROUTE = '/dashboard';

export function activeNavItem(pathname: string): INavItem | null {
    const normalized = pathname.replace(/\/+$/, '') || '/';
    return navItems.find((item) => item.href === normalized) ?? null;
}
