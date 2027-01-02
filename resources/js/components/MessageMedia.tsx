import { ImageOff } from 'lucide-react';
import { type ImgHTMLAttributes, useCallback, useRef, useState } from 'react';
import { LoadingStatus, Spinner } from '@/components/Loading';
import { useI18n } from '@/lib/i18n/provider';

export function MessageImage(props: ImgHTMLAttributes<HTMLImageElement>) {
    return <ImageState key={props.src} {...props} />;
}

function ImageState({ className = '', alt = '', ...props }: ImgHTMLAttributes<HTMLImageElement>) {
    const { t } = useI18n();
    const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
    const imageRef = useCallback((node: HTMLImageElement | null) => {
        if (node?.complete) setState(node.naturalWidth > 0 ? 'ready' : 'error');
    }, []);
    return (
        <span
            className={`media-state media-state-${state} ${className}`}
            aria-busy={state === 'loading'}
            title={state === 'error' ? t('common.mediaFailed') : undefined}
        >
            {state !== 'error' ? (
                <img
                    {...props}
                    alt={alt}
                    decoding="async"
                    ref={imageRef}
                    onLoad={() => setState('ready')}
                    onError={() => setState('error')}
                />
            ) : (
                <span className="media-failed" role="img" aria-label={`${t('common.mediaFailed')} ${alt}`}>
                    <ImageOff size={18} aria-hidden="true" />
                </span>
            )}
            {state === 'loading' && (
                <span className="media-loading" aria-label={t('common.mediaLoading')} role="img">
                    <Spinner />
                </span>
            )}
        </span>
    );
}

export function MessagePlayer(props: {
    kind: 'video' | 'audio';
    src: string;
    label: string;
    preload?: 'none' | 'metadata';
}) {
    return <PlayerState key={props.src} {...props} />;
}

function PlayerState({ kind: Player, src, label, preload = 'none' }: Parameters<typeof MessagePlayer>[0]) {
    const { t } = useI18n();
    const mediaRef = useRef<HTMLMediaElement | null>(null);
    const [state, setState] = useState<'loading' | 'ready' | 'error'>(preload === 'none' ? 'ready' : 'loading');
    return (
        <div className="media-player" aria-busy={state === 'loading'}>
            <Player
                ref={(node) => {
                    mediaRef.current = node;
                }}
                src={src}
                controls
                preload={preload}
                aria-label={label}
                onLoadStart={() => {
                    if (preload !== 'none') setState('loading');
                }}
                onLoadedMetadata={() => setState('ready')}
                onCanPlay={() => setState('ready')}
                onPlaying={() => setState('ready')}
                onPause={() => setState('ready')}
                onWaiting={() => setState('loading')}
                onError={() => setState('error')}
            />
            {state === 'loading' && <LoadingStatus label={t('common.mediaLoading')} />}
            {state === 'error' && (
                <span className="media-player-error" role="status">
                    {t('common.mediaFailed')}
                    <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                            setState('loading');
                            mediaRef.current?.load();
                        }}
                    >
                        {t('common.mediaRetry')}
                    </button>
                </span>
            )}
        </div>
    );
}
