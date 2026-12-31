import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'size'> & { size?: number };

export default function Message({ size = 24, strokeWidth = 1.25, ...props }: IconProps & { strokeWidth?: number }) {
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
            <path d="M22 2L11 13M22 2l-5 7M22 2l-3 9M22 2c0 5.523-4.477 10-10 10S2 17.523 2 12 6.477 2 12 2z" />
        </svg>
    );
}
