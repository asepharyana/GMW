/** Insert or replace one row in a sorted list without touching the others. */
export function upsertSorted<T>(items: T[], item: T, keyOf: (item: T) => string, compare: (a: T, b: T) => number): T[] {
    const key = keyOf(item);
    const index = items.findIndex((existing) => keyOf(existing) === key);
    if (index >= 0) {
        const next = items.slice();
        next[index] = item;
        return next;
    }
    const next = items.slice();
    const at = next.findIndex((existing) => compare(item, existing) < 0);
    if (at === -1) next.push(item);
    else next.splice(at, 0, item);
    return next;
}

/** Newest messages first, matching the server's `(created_at, id)` order. */
export function compareMessagesNewestFirst(
    a: { created_at: number; id: string },
    b: { created_at: number; id: string },
): number {
    if (a.created_at !== b.created_at) return b.created_at - a.created_at;
    return b.id.localeCompare(a.id);
}

/** Newest verdicts first, matching the server's `(created_at, message_id)` order. */
export function compareVerdictsNewestFirst(
    a: { created_at: number; message_id: string },
    b: { created_at: number; message_id: string },
): number {
    if (a.created_at !== b.created_at) return b.created_at - a.created_at;
    return b.message_id.localeCompare(a.message_id);
}
