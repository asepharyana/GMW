import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'size'> & { size?: number };

export default function Locale({ size = 24, strokeWidth = 1.25, ...props }: IconProps & { strokeWidth?: number }) {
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
            {...props}
        >
            <path d="M4 4v16h16V4z" />
            <path d="M8 8h8M8 12h8M8 16h8" />
        </svg>
    );
}
