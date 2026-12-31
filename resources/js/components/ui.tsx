import { Link } from '@inertiajs/react';
import { ArrowUpRight, CalendarDays, type LucideIcon } from 'lucide-react';
import {
    type ButtonHTMLAttributes,
    type ComponentProps,
    type InputHTMLAttributes,
    type ReactNode,
    type SelectHTMLAttributes,
    forwardRef,
} from 'react';

export type Tone = 'neutral' | 'good' | 'danger' | 'error' | 'warn';

function cx(...parts: Array<string | false | null | undefined>): string {
    return parts.filter(Boolean).join(' ');
}

/** Compact masthead: title, one intro line, metadata, and right-aligned actions. */
export function PageHeader({
    title,
    intro,
    meta,
    actions,
    id,
}: {
    title: string;
    intro?: string;
    meta?: ReactNode;
    actions?: ReactNode;
    id?: string;
}) {
    return (
        <header className="page-header">
            <div>
                <h1 id={id}>{title}</h1>
                {intro && <p className="page-header-intro">{intro}</p>}
                {meta && <div className="page-header-meta">{meta}</div>}
            </div>
            {actions && <div className="page-header-actions">{actions}</div>}
        </header>
    );
}

/** Mono date/scope label used as hero metadata. */
export function AllTimeLabel({ children }: { children: ReactNode }) {
    return (
        <span className="date-label">
            <CalendarDays size={14} aria-hidden="true" />
            {children}
        </span>
    );
}

/** Numbered ruled section heading; `id` labels the owning section. */
export function SectionHeading({
    index,
    kicker,
    title,
    id,
    aside,
    description,
    level = 2,
}: {
    index?: string;
    kicker?: string;
    title: string;
    id: string;
    aside?: ReactNode;
    description?: string;
    level?: 2 | 3;
}) {
    const Heading = level === 3 ? 'h3' : 'h2';
    return (
        <div className="section-heading">
            <span className="section-index" aria-hidden="true">
                {index ?? ''}
            </span>
            <div className="section-heading-main">
                {kicker && <div className="section-kicker">{kicker}</div>}
                <Heading id={id}>{title}</Heading>
                {description && <p>{description}</p>}
            </div>
            {aside && <div className="section-aside">{aside}</div>}
        </div>
    );
}

/** Poster, outlined, or plain readout; keys the value to replay the change tick. */
export function Readout({
    label,
    value,
    unit,
    note,
    variant = 'plain',
    ariaLabel,
    className,
}: {
    label: ReactNode;
    value: string;
    unit?: string;
    note?: ReactNode;
    variant?: 'poster' | 'outline' | 'plain';
    ariaLabel?: string;
    className?: string;
}) {
    return (
        <div
            className={cx('readout', `readout--${variant}`, variant !== 'plain' && `readout-${variant}`, className)}
            role="group"
            aria-label={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
        >
            <span className="readout-label">{label}</span>
            <span key={value} className="readout-value">
                {value}
                {unit && <em>{unit}</em>}
            </span>
            {note && <span className="readout-note">{note}</span>}
        </div>
    );
}

/** Six-pixel decorative status dot; always paired with a visible text label. */
export function StatusDot({ tone }: { tone: Tone }) {
    return <span className={cx('status-dot', `status-${tone}`)} aria-hidden="true" />;
}

/** Dot + word status badge. Text is required so status never relies on colour alone. */
export function Badge({
    tone,
    children,
    dot = true,
    size = 'md',
    className,
}: {
    tone: Tone;
    children: ReactNode;
    dot?: boolean;
    size?: 'sm' | 'md';
    className?: string;
}) {
    return (
        <span className={cx('badge', `badge-${tone}`, size === 'sm' && 'badge-sm', className)}>
            {dot && <StatusDot tone={tone} />}
            <span>{children}</span>
        </span>
    );
}

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';
export type ButtonSize = 'md' | 'sm';

function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', className?: string) {
    return cx('button', `button-${variant}`, size === 'sm' && 'button-sm', className);
}

export function Button({
    variant = 'secondary',
    size = 'md',
    loading = false,
    loadingLabel,
    leftIcon: LeftIcon,
    rightIcon: RightIcon,
    children,
    className,
    disabled,
    type = 'button',
    ...rest
}: {
    variant?: ButtonVariant;
    size?: ButtonSize;
    loading?: boolean;
    loadingLabel?: string;
    leftIcon?: LucideIcon;
    rightIcon?: LucideIcon;
    children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
    return (
        <button
            type={type}
            className={buttonClasses(variant, size, className)}
            disabled={disabled || loading}
            aria-busy={loading || undefined}
            {...rest}
        >
            {LeftIcon && <LeftIcon size={16} aria-hidden="true" />}
            <span>{loading && loadingLabel ? loadingLabel : children}</span>
            {RightIcon && <RightIcon size={16} aria-hidden="true" />}
        </button>
    );
}

export function ButtonLink({
    href,
    variant = 'secondary',
    size = 'md',
    leftIcon: LeftIcon,
    rightIcon: RightIcon,
    children,
    className,
    ...rest
}: {
    href: string;
    variant?: ButtonVariant;
    size?: ButtonSize;
    leftIcon?: LucideIcon;
    rightIcon?: LucideIcon;
    children: ReactNode;
} & Omit<ComponentProps<typeof Link>, 'href' | 'children' | 'size'>) {
    return (
        <Link href={href} className={buttonClasses(variant, size, className)} {...rest}>
            {LeftIcon && <LeftIcon size={16} aria-hidden="true" />}
            <span>{children}</span>
            {RightIcon && <RightIcon size={16} aria-hidden="true" />}
        </Link>
    );
}

export const IconButton = forwardRef<
    HTMLButtonElement,
    {
        label: string;
        icon: LucideIcon;
        iconSize?: 16 | 18 | 20;
        tooltip?: string;
    } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'>
>(function IconButton({ label, icon: Icon, iconSize = 18, tooltip, className, type = 'button', ...rest }, ref) {
    return (
        <button
            ref={ref}
            type={type}
            className={cx('icon-button', className)}
            aria-label={label}
            title={tooltip ?? label}
            {...rest}
        >
            <Icon size={iconSize} aria-hidden="true" />
        </button>
    );
});

export type TextInputProps = {
    id: string;
    label: string;
    hideLabel?: boolean;
    icon?: LucideIcon;
} & InputHTMLAttributes<HTMLInputElement>;

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
    { id, label, hideLabel = false, icon: Icon, className, ...rest },
    ref,
) {
    const input = <input id={id} ref={ref} className={cx('input', className)} {...rest} />;
    return (
        <div className="field">
            <label htmlFor={id} className={hideLabel ? 'sr-only' : 'field-label'}>
                {label}
            </label>
            {Icon ? (
                <div className="field-with-icon">
                    <Icon size={16} aria-hidden="true" />
                    {input}
                </div>
            ) : (
                input
            )}
        </div>
    );
});

export type SelectInputProps = {
    id: string;
    label: string;
    hideLabel?: boolean;
    icon?: LucideIcon;
    children: ReactNode;
} & SelectHTMLAttributes<HTMLSelectElement>;

export const SelectInput = forwardRef<HTMLSelectElement, SelectInputProps>(function SelectInput(
    { id, label, hideLabel = false, icon: Icon, children, className, ...rest },
    ref,
) {
    const select = (
        <select id={id} ref={ref} className={cx('select', className)} {...rest}>
            {children}
        </select>
    );
    return (
        <div className="field">
            <label htmlFor={id} className={hideLabel ? 'sr-only' : 'field-label'}>
                {label}
            </label>
            {Icon ? (
                <div className="field-with-icon">
                    <Icon size={16} aria-hidden="true" />
                    {select}
                </div>
            ) : (
                select
            )}
        </div>
    );
});

/** Alias for callers that refer to the select primitive as SelectField. */
export const SelectField = SelectInput;

export function FilterTabs<T extends string>({
    value,
    onChange,
    label,
    options,
}: {
    value: T;
    onChange: (value: T) => void;
    label: string;
    options: Array<{ value: T; label: string; count?: number }>;
}) {
    return (
        <div className="filter-tabs" role="group" aria-label={label}>
            {options.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    aria-pressed={value === option.value}
                    onClick={() => onChange(option.value)}
                >
                    <span>{option.label}</span>
                    {option.count !== undefined && <span>{option.count}</span>}
                </button>
            ))}
        </div>
    );
}

/** Full-width ruled banner offering a reload after a realtime event arrived mid-read. */
export function RefreshBanner({
    message,
    label,
    disabled,
    onRefresh,
}: {
    message: string;
    label: string;
    disabled: boolean;
    onRefresh: () => void;
}) {
    return (
        <div className="refresh-banner" role="status" aria-live="polite">
            <span>{message}</span>
            <button type="button" className="button button-quiet" disabled={disabled} onClick={onRefresh}>
                {label}
                <ArrowUpRight size={14} aria-hidden="true" />
            </button>
        </div>
    );
}

/** Full-width ruled banner for a failed request, with the retry that repeats it. */
export function ErrorBanner({
    message,
    retryLabel,
    disabled,
    onRetry,
}: {
    message: string;
    retryLabel: string;
    disabled: boolean;
    onRetry: () => void;
}) {
    return (
        <div className="error-banner" role="alert" aria-live="assertive">
            <span>{message}</span>
            <button type="button" className="button button-quiet" disabled={disabled} onClick={onRetry}>
                {retryLabel}
            </button>
        </div>
    );
}

export function EmptyState({
    icon: Icon,
    title,
    body,
    compact = false,
    action,
}: {
    icon: LucideIcon;
    title: string;
    body: string;
    compact?: boolean;
    action?: ReactNode;
}) {
    return (
        <div className={cx('empty-state', compact && 'empty-state-compact')}>
            <Icon size={compact ? 24 : 30} strokeWidth={1.4} aria-hidden="true" />
            <h3>{title}</h3>
            <p>{body}</p>
            {action}
        </div>
    );
}

/** Two-letter square avatar tile on the fixed plate stage. */
export function RecordAvatar({ name, index }: { name: string; index: number }) {
    return (
        <div className={cx('record-avatar', `avatar-tone-${index % 5}`)} aria-hidden="true">
            {name.slice(0, 2).toUpperCase()}
        </div>
    );
}
