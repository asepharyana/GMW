import type { SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'size'> & { size?: number };

export default function Dot({ size = 10, ...props }: IconProps) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none" {...props}>
            <circle cx="12" cy="12" r="10" />
        </svg>
    );
}
