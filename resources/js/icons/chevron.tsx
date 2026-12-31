import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'size'> & { size?: number };

export default function Chevron({
    size = 24,
    strokeWidth = 1.25,
    direction = 'right',
    ...props
}: IconProps & { strokeWidth?: number; direction?: 'up' | 'down' | 'left' | 'right' }) {
    const rotation = { up: -90, down: 90, left: 180, right: 0 }[direction];
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ transform: `rotate(${rotation}deg)` }}
            {...props}
        >
            <polyline points="18 6 12 12 18 18" />
        </svg>
    );
}
