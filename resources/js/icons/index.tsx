import type { SVGProps } from 'react';

interface IconBaseProps extends Omit<SVGProps<SVGSVGElement>, 'size'> {
    size?: number;
}

/** Icon wrapper: aria-hidden by default; parent passes aria-label for icon-only controls. */
export function Icon({
    children,
    ariaLabel,
    className,
    ...props
}: { children: React.ReactNode; ariaLabel?: string; className?: string } & IconBaseProps) {
    return (
        <svg
            className={`icon ${className ?? ''}`}
            aria-hidden={ariaLabel ? undefined : true}
            aria-label={ariaLabel}
            focusable="false"
            {...props}
        >
            {children}
        </svg>
    );
}

export { default as Channel } from './channel';
export { default as Message } from './message';
export { default as Verdict } from './verdict';
export { default as Action } from './action';
export { default as Guild } from './guild';
export { default as Clock } from './clock';
export { default as Dot } from './dot';
export { default as Theme } from './theme';
export { default as Locale } from './locale';
export { default as Chevron } from './chevron';
export { default as Close } from './close';
