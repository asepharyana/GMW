// New Broadside Ledger design-system primitives (re-exported for new code)
export { Kicker, ChapterHead, Readout, Tally, Folio, WireLabel } from './ui/typography';
export { Band, Rule, Hairline, Margin, Well } from './ui/surface';
export { StatusDot, StatusEdge, VerdictChip, ActionChip } from './ui/status';
export { LocaleForm, ThemeSwitch, SiftTabs, SiftSearch } from './ui/controls';
export { VoidState } from './ui/empty';
export { PersonMark, FolioMark } from './ui/identity';

import { ArrowUpRight, CalendarDays, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * The page title block: eyebrow, heading, intro, and a right-aligned action area.
 *
 * Every page repeated this markup with slightly different spacing and label
 * case; one component keeps the three pages aligned.
 */
export function PageHeading({
    eyebrow,
    title,
    intro,
    actions,
}: {
    eyebrow: string;
    title: string;
    intro: string;
    actions?: ReactNode;
}) {
    return (
        <div className="page-heading">
            <div>
                <div className="eyebrow">
                    <span className="eyebrow-line" /> {eyebrow}
                </div>
                <h1>
                    {title}
                    <span className="heading-period">.</span>
                </h1>
                <p>{intro}</p>
            </div>
            {actions && <div className="heading-actions">{actions}</div>}
        </div>
    );
}

/** The "all time" chip the overview heading carries. */
export function AllTimeLabel({ children }: { children: ReactNode }) {
    return (
        <span className="date-label">
            <CalendarDays size={15} /> {children}
        </span>
    );
}

export interface StatCardProps {
    label: string;
    value: string;
    note: string;
    icon: LucideIcon;
    tone?: 'good' | 'danger' | 'error' | 'warn' | '';
}

/** One card in the top statistics row. */
export function StatCard({ label, value, note, icon: Icon, tone = '' }: StatCardProps) {
    return (
        <section className={`stat-card ${tone ? `stat-tone-${tone}` : ''}`}>
            <div className="stat-topline">
                <span className="stat-label">{label}</span>
                <span className="stat-icon">
                    <Icon size={17} strokeWidth={1.8} />
                </span>
            </div>
            <div className="stat-value">{value}</div>
            <div className="stat-note">{note}</div>
        </section>
    );
}

/** A panel heading: kicker, title, and an optional right-hand slot. */
export function PanelHeading({
    kicker,
    title,
    aside,
    id,
    subtitle,
}: {
    kicker: string;
    title: string;
    aside?: ReactNode;
    id?: string;
    subtitle?: string;
}) {
    return (
        <div className="panel-heading">
            <div>
                <div className="panel-kicker">{kicker}</div>
                <h2 className="panel-title" id={id}>
                    {title}
                </h2>
                {subtitle && <p className="panel-subtitle">{subtitle}</p>}
            </div>
            {aside}
        </div>
    );
}

/** The banner offering a reload after a realtime event arrived mid-read. */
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
                <ArrowUpRight size={14} />
            </button>
        </div>
    );
}

/** A failed load, with the retry that repeats the exact request that failed. */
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

/** The empty state shared by the lists. */
export function EmptyState({
    icon: Icon,
    title,
    body,
    compact = false,
}: {
    icon: LucideIcon;
    title: string;
    body: string;
    compact?: boolean;
}) {
    return (
        <div className={`empty-state ${compact ? 'empty-state-compact' : ''}`}>
            <Icon size={compact ? 24 : 30} strokeWidth={1.4} />
            <h3>{title}</h3>
            <p>{body}</p>
        </div>
    );
}

/** The two-letter avatar tile used by every record row. */
export function RecordAvatar({ name, index }: { name: string; index: number }) {
    return (
        <div className={`record-avatar avatar-tone-${index % 5}`} aria-hidden>
            {name.slice(0, 2).toUpperCase()}
        </div>
    );
}
