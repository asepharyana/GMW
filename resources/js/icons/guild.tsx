import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'size'> & { size?: number };

export default function Guild({ size = 24, strokeWidth = 1.25, ...props }: IconProps & { strokeWidth?: number }) {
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
            <circle cx="12" cy="12" r="10" />
            <path d="M12 2v20M2 12h20" />
        </svg>
    );
}
