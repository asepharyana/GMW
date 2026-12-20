import { useEchoPublic } from '@laravel/echo-react';
import { useCallback, useRef } from 'react';

export interface MessageCreatedEvent {
    id: string;
    guild_id: string;
    channel_id: string;
    thread_id: string | null;
    user_id: string;
    username: string;
    created_at: number;
}

export interface MessageUpdatedEvent {
    id: string;
    edited_at: number;
    ai_status: string;
}

export interface MessageDeletedEvent {
    id: string;
    deleted_at: number;
}

export interface MessageAnalyzedEvent {
    message_id: string;
    status: string;
    updated_at: number;
}

export interface ModerationActionEvent {
    id: string;
    message_id: string | null;
    action_type: string;
    status: string;
}

export type MessageEventKind = 'created' | 'updated' | 'deleted' | 'analyzed' | 'action';

export interface MessageEventHandlers {
    onCreated?: (event: MessageCreatedEvent) => void;
    onUpdated?: (event: MessageUpdatedEvent) => void;
    onDeleted?: (event: MessageDeletedEvent) => void;
    onAnalyzed?: (event: MessageAnalyzedEvent) => void;
    onAction?: (event: ModerationActionEvent) => void;
}

/**
 * Subscribe once per page to every message-related realtime event.
 *
 * `useEchoPublic` memoizes its callback with an empty dependency list, so an
 * inline handler would capture the first render's state forever. The stable
 * dispatchers below read the latest handlers through a ref instead.
 */
export function useMessageEvents(handlers: MessageEventHandlers): void {
    const handlersRef = useRef(handlers);
    handlersRef.current = handlers;

    const created = useCallback((event: MessageCreatedEvent) => handlersRef.current.onCreated?.(event), []);
    const updated = useCallback((event: MessageUpdatedEvent) => handlersRef.current.onUpdated?.(event), []);
    const deleted = useCallback((event: MessageDeletedEvent) => handlersRef.current.onDeleted?.(event), []);
    const analyzed = useCallback((event: MessageAnalyzedEvent) => handlersRef.current.onAnalyzed?.(event), []);
    const action = useCallback((event: ModerationActionEvent) => handlersRef.current.onAction?.(event), []);

    useEchoPublic<MessageCreatedEvent>('gmw', 'message_created', created);
    useEchoPublic<MessageUpdatedEvent>('gmw', 'message_updated', updated);
    useEchoPublic<MessageDeletedEvent>('gmw', 'message_deleted', deleted);
    useEchoPublic<MessageAnalyzedEvent>('gmw', 'message_analyzed', analyzed);
    useEchoPublic<ModerationActionEvent>('gmw', 'moderation_action', action);
}
