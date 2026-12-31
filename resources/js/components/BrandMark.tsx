export function BrandMark({ size = 40, className = '' }: { size?: number; className?: string }) {
    return (
        <img
            src="/brand/logo-mark.png"
            alt=""
            aria-hidden="true"
            width={size}
            height={size}
            className={`pixel-art ${className}`.trim()}
            decoding="async"
        />
    );
}

export function AssistantSprite({ size = 28, className = '' }: { size?: number; className?: string }) {
    return (
        <img
            src="/brand/assistant-avatar.png"
            alt=""
            aria-hidden="true"
            width={size}
            height={size}
            className={`pixel-art ${className}`.trim()}
            decoding="async"
        />
    );
}
