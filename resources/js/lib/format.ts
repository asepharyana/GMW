const numberFormatter = new Intl.NumberFormat('id-ID');
const dateTimeFormatter = new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
});

export function formatNumber(value: number | null | undefined): string {
    return numberFormatter.format(value ?? 0);
}

export function formatDateTime(epochMs: number | null | undefined): string {
    if (!epochMs) return '—';
    return dateTimeFormatter.format(new Date(epochMs));
}
