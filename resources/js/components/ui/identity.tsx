/** PersonMark: two-letter initial tile, replaces RecordAvatar. Decorative. */
export function PersonMark({ name }: { name: string; index?: number }) {
    const initials = name.slice(0, 2).toUpperCase();
    return (
        <div className="person-mark" aria-hidden="true" title={name}>
            {initials}
        </div>
    );
}

/** FolioMark: geometric line-art wordmark/mark, replaces BrandMark. Decorative. */
export function FolioMark({ size = 32, className }: { size?: number; className?: string }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`folio-mark ${className ?? ''}`}
            aria-hidden="true"
        >
            <rect x="2" y="2" width="20" height="20" rx="2" />
            <path d="M22 12c0 5.523-4.477 10-10 10S2 17.523 2 12 6.477 2 12 2s10 4.477 10 10Z" />
            <path d="M12 2L12 22M2 12H22" />
        </svg>
    );
}
