import type { ReactNode } from 'react';

/** VoidState: ruled strip + one sentence, never an empty card. */
export function VoidState({ title, body, icon }: { title: ReactNode; body: ReactNode; icon?: ReactNode }) {
    return (
        <div className="void-state" role="status" aria-live="polite">
            {icon && (
                <span className="void-state-icon" aria-hidden="true">
                    {icon}
                </span>
            )}
            <h3 className="void-state-title">{title}</h3>
            <p className="void-state-body">{body}</p>
        </div>
    );
}
