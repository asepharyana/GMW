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
        label: 'Ringkasan',
        shortLabel: 'Ringkasan',
        description: 'Komunitas dalam satu pandang',
        order: 1,
    },
    {
        href: '/messages',
        label: 'Pesan',
        shortLabel: 'Pesan',
        description: 'Arsip percakapan',
        order: 2,
    },
    {
        href: '/moderation',
        label: 'Moderasi',
        shortLabel: 'Moderasi',
        description: 'Keputusan & penegakan',
        order: 3,
    },
] as const;

export const DEFAULT_ROUTE = '/dashboard';

export function activeNavItem(pathname: string): INavItem | null {
    const normalized = pathname.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    return navItems.find((item) => item.href === normalized) ?? null;
}
