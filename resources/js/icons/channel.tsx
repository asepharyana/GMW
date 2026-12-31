import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'size'> & { size?: number };

export default function Channel({ size = 24, strokeWidth = 1.25, ...props }: IconProps & { strokeWidth?: number }) {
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
            <path d="M16 2v20M8 2v20M12 2v20" />
            <path d="M2 12h20" />
        </svg>
    );
}
