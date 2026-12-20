import type { MessageExtrasData } from '@/components/MessageExtras';

/** The per-card payload the realtime endpoint returns. */
export interface MessageCard {
    id: string;
    guild_id: string;
    channel_id: string;
    thread_id: string | null;
    user_id: string;
    username: string;
    content: string;
    edited_content: string | null;
    created_at: number;
    edited_at: number | null;
    deleted_at: number | null;
    ai_status: string;
    verdict_status: string | null;
    verdict_reason: string | null;
    verdict_analysis: string | null;
    verdict_confidence: number | null;
    verdict_action: string | null;
    verdict_categories: string[];
    verdict_created_at: number | null;
    extras: MessageExtrasData | null;
}

/** Fetch one card; `null` means the message is hidden (skipped or excluded). */
export async function fetchMessageCard(id: string, signal?: AbortSignal): Promise<MessageCard | null> {
    const response = await fetch(`/api/v1/messages/${encodeURIComponent(id)}/card`, { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Message card request failed with status ${response.status}`);
    return (await response.json()) as MessageCard;
}

export function messageMatchesFilters(
    card: Pick<MessageCard, 'channel_id' | 'content' | 'edited_content'>,
    filters: { channel: string; search: string },
): boolean {
    if (filters.channel && card.channel_id !== filters.channel) return false;
    const query = filters.search.trim().toLowerCase();
    if (!query) return true;
    const body = (card.edited_content || card.content || '').toLowerCase();
    return body.includes(query);
}
