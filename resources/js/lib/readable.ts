/**
 * Stored moderation text can arrive as ciphertext when the server holds a value
 * it could not decrypt (for example a missing or rotated key). The screen must
 * never print that wire format, so every display path passes through here.
 */
const ENC_PREFIX = 'enc:v1:';
const ENC_SENTINEL = '[encrypted]';

/** Whether a stored value is ciphertext or the cipher's unreadable sentinel. */
export function isUnreadable(value: string | null | undefined): boolean {
    const text = value?.trim();
    if (!text) return false;
    return text.startsWith(ENC_PREFIX) || text === ENC_SENTINEL;
}

/** Trimmed display text, or null when the value is empty or unreadable ciphertext. */
export function readableText(value: string | null | undefined): string | null {
    const text = value?.trim();
    if (!text || isUnreadable(text)) return null;
    return text;
}

/** Readable values from a list, dropping empty entries and ciphertext. */
export function readableList(values: string[] | null | undefined): string[] {
    if (!values) return [];
    return values.map((value) => readableText(value)).filter((value): value is string => value !== null);
}

/**
 * Text for a stored content field: the readable value, an encrypted notice when
 * the value is ciphertext, or the caller's empty-state label.
 */
export function contentText(value: string | null | undefined, empty: string, encrypted: string): string {
    return readableText(value) ?? (isUnreadable(value) ? encrypted : empty);
}
