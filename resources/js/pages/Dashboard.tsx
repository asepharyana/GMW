// HERO: the fourteen-day signal plot pairs actual message volume with a quiet verdict ring.
import { Head, Link } from '@inertiajs/react';
import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ArrowRight, Gauge, Hash, ShieldCheck, Trash2, Users } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { ListSkeleton, LoadingStatus } from '@/components/Loading';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { AllTimeLabel, EmptyState, ErrorBanner, PageHeading, PanelHeading, RecordAvatar } from '@/components/ui';
import { fetchJson } from '@/lib/api';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';
import { contentText, readableText } from '@/lib/readable';
import { useMessageEvents } from '@/lib/realtime-events';
import { useCoalescedLoader } from '@/lib/use-coalesced-loader';
import { dashboardStatusBadge } from '@/lib/verdicts';

gsap.registerPlugin(useGSAP, ScrollTrigger);

interface DashboardProps {
    stats: {
        totalMessages: number;
        activeUsers: number;
        activeChannels: number;
        deletedVerdicts: number;
        cleanVerdicts: number;
        errorVerdicts: number;
    };
    activity: Array<{ day: string; count: number }>;
    leaderboards: {
        topUsers: Array<{ userId: string; username: string; messageCount: number }>;
        topChannels: Array<{ channelId: string; name: string; messageCount: number }>;
    };
}

interface RecentDecision {
    message_id: string;
    status: string;
    reason: string | null;
    analysis?: string | null;
    ai_status?: string | null;
    confidence: number | null;
    action: string | null;
    categories: string[];
    created_at: number;
    username: string;
    content: string;
}

/**
 * Round an axis maximum up so its quarters are whole numbers.
 *
 * A chart peak of 5 produced tick labels 5, 4, 3, 1, 0 because each quarter was
 * rounded independently. Picking a top that is divisible by 4 keeps the labels
 * evenly spaced, and adding headroom stops the tallest bar from touching the
 * top gridline.
 */
function niceAxisTop(max: number): number {
    if (max <= 4) return 4;
    const step = Math.ceil(max / 4);
    const magnitude = 10 ** Math.max(0, String(step).length - 1);
    const roundedStep = Math.ceil(step / magnitude) * magnitude;
    return roundedStep * 4;
}

export default function Dashboard({
    stats: initialStats,
    activity: initialActivity,
    leaderboards: initialLeaderboards,
}: DashboardProps) {
    const { t, tn } = useI18n();
    const { formatNumber, formatDateTime, formatDay } = useFormatters();
    const [stats, setStats] = useState(initialStats);
    const [activity, setActivity] = useState(initialActivity);
    const [leaderboards, setLeaderboards] = useState(initialLeaderboards);
    const [overviewError, setOverviewError] = useState('');
    const [decisionRevisions, setDecisionRevisions] = useState<Record<string, number>>({});
    const [hoveredDay, setHoveredDay] = useState<string | null>(null);
    const [focusedDay, setFocusedDay] = useState<string | null>(null);
    const [pinnedDay, setPinnedDay] = useState<string | null>(null);
    const [recentDecisions, setRecentDecisions] = useState<RecentDecision[] | null>(null);
    const [decisionsLoading, setDecisionsLoading] = useState(true);
    const [decisionsRefreshing, setDecisionsRefreshing] = useState(false);
    const [decisionsError, setDecisionsError] = useState('');
    const dashboardRef = useRef<HTMLDivElement>(null);
    const introTimeline = useRef<gsap.core.Timeline | null>(null);
    const hasDecisions = useRef(false);
    const animatedDecisionStates = useRef(new Map<string, string>());
    const previousRankValues = useRef(new Map<string, number>());
    const rankMotionReady = useRef(false);
    const previousStats = useRef(stats);
    const previousActivity = useRef(activity);
    const previousAxisTop = useRef<number | null>(null);
    const previousVerdictAngles = useRef<{ clean: number; deleted: number; total: number } | null>(null);
    const refreshDecisionsRef = useRef<() => void>(() => {});
    const days = activity;
    const maxActivity = Math.max(1, ...days.map((item) => item.count));
    const axisTop = niceAxisTop(maxActivity);
    const tickStep = axisTop / 4;
    const yTicks = [4, 3, 2, 1, 0].map((i) => i * tickStep);
    const totalActivity = days.reduce((sum, item) => sum + item.count, 0);
    const totalVerdicts = stats.cleanVerdicts + stats.deletedVerdicts + stats.errorVerdicts;
    const cleanPercent = totalVerdicts ? Math.round((stats.cleanVerdicts / totalVerdicts) * 100) : 0;
    const cleanAngle = totalVerdicts ? (stats.cleanVerdicts / totalVerdicts) * 360 : 0;
    const deletedAngle = totalVerdicts ? ((stats.cleanVerdicts + stats.deletedVerdicts) / totalVerdicts) * 360 : 0;
    const maxChannel = Math.max(1, ...leaderboards.topChannels.map((channel) => channel.messageCount));
    const maxUser = Math.max(1, ...leaderboards.topUsers.map((user) => user.messageCount));
    const activeDay = pinnedDay ?? focusedDay ?? hoveredDay;
    const selected = days.find((item) => item.day === activeDay);
    const focusedIndex = activeDay ? days.findIndex((item) => item.day === activeDay) : -1;
    const tracePath = days
        .map((item, index) => {
            const x = ((index + 0.5) / days.length) * 100;
            const y = 100 - (item.count / axisTop) * 100;
            return (index === 0 ? 'M' : 'L') + ' ' + x.toFixed(2) + ' ' + y.toFixed(2);
        })
        .join(' ');

    useGSAP(
        () => {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

            const root = dashboardRef.current;
            if (!root) return;

            const timeline = gsap.timeline({ defaults: { ease: 'power3.out' } });
            introTimeline.current = timeline;
            timeline.from('.eyebrow-line', { scaleX: 0, transformOrigin: 'left', duration: 0.38 });
            timeline.from(
                '.page-heading h1',
                { yPercent: 110, rotationX: -18, autoAlpha: 0, duration: 0.76 },
                '-=0.12',
            );
            timeline.from(
                '.page-heading p, .heading-actions > *',
                { y: 12, autoAlpha: 0, duration: 0.48, stagger: 0.08 },
                '-=0.4',
            );
            timeline.from(
                '.hero-main',
                {
                    y: 26,
                    rotationX: -8,
                    autoAlpha: 0,
                    duration: 0.8,
                    transformPerspective: 1000,
                    clearProps: 'transform,opacity,visibility',
                },
                '-=0.18',
            );
            timeline.from(
                '.hero-cell',
                {
                    y: 22,
                    autoAlpha: 0,
                    duration: 0.62,
                    stagger: 0.07,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                },
                '<+=0.1',
            );
            timeline.from('.hero-label, .hero-note', { y: 10, autoAlpha: 0, duration: 0.44, stagger: 0.06 }, '<+=0.12');
            const statValues = root.querySelectorAll<HTMLElement>('.stat-value, .hero-cell-value');
            const statCounts = [
                stats.totalMessages,
                stats.activeUsers,
                stats.activeChannels,
                stats.deletedVerdicts,
                stats.cleanVerdicts,
            ];
            statCounts.forEach((count, index) => {
                const element = statValues[index];
                if (!element) return;
                const counter = { value: 0 };
                timeline.to(
                    counter,
                    {
                        value: count,
                        duration: 1.12,
                        ease: 'power2.out',
                        onUpdate: () => {
                            element.textContent = formatNumber(Math.round(counter.value));
                        },
                    },
                    index === 0 ? '-=0.58' : '<+=0.07',
                );
            });
            timeline.from('.activity-panel', { y: 24, scale: 0.985, autoAlpha: 0, duration: 0.7 }, '-=0.52');
            timeline.from(
                '.chart-grid > span',
                { scaleX: 0, transformOrigin: 'left', duration: 0.42, stagger: 0.07 },
                '-=0.38',
            );
            timeline.from(
                '.chart-bar',
                { scaleY: 0, transformOrigin: 'bottom', duration: 0.76, stagger: 0.028, ease: 'elastic.out(1, 0.65)' },
                '-=0.26',
            );

            const trace = root.querySelector<SVGPathElement>('.chart-trace path');
            if (trace) {
                const length = trace.getTotalLength();
                gsap.set(trace, { strokeDasharray: length, strokeDashoffset: length });
                timeline.to(trace, { strokeDashoffset: 0, duration: 1.25, ease: 'power2.inOut' }, '-=0.82');
            }
            timeline.fromTo(
                '.chart-scan',
                { xPercent: -130, autoAlpha: 0 },
                { xPercent: 530, autoAlpha: 0.85, duration: 1.28, ease: 'power1.inOut' },
                '-=1.08',
            );
            timeline.to('.chart-scan', { autoAlpha: 0, duration: 0.3 }, '-=0.18');

            timeline.from('.verdict-panel', { y: 26, x: 14, autoAlpha: 0, duration: 0.68 }, '-=0.52');
            timeline.fromTo(
                '.spectrum-seg',
                { scaleX: 0, autoAlpha: 0 },
                {
                    scaleX: 1,
                    autoAlpha: 1,
                    transformOrigin: 'left center',
                    duration: 0.9,
                    stagger: 0.09,
                    ease: 'power3.out',
                },
                '-=0.34',
            );
            timeline.from(
                '.verdict-share > strong, .verdict-share > span',
                { y: 14, autoAlpha: 0, duration: 0.52, stagger: 0.06 },
                '-=0.78',
            );
            timeline.from('.verdict-legend > div', { x: 12, autoAlpha: 0, duration: 0.4, stagger: 0.08 }, '-=0.76');
            timeline.from(
                '.verdict-panel .panel-footnote p',
                { y: 8, autoAlpha: 0, duration: 0.38, stagger: 0.07 },
                '-=0.44',
            );
            const marker = root.querySelector<SVGCircleElement>('.chart-trace-marker');
            if (marker)
                gsap.to(marker, {
                    scale: 1.55,
                    transformOrigin: 'center',
                    duration: 1.15,
                    repeat: -1,
                    yoyo: true,
                    ease: 'sine.inOut',
                });
            root.querySelectorAll<HTMLElement>('.overview-analysis-panel, .ranking-panel, .overview-note').forEach(
                (panel) => {
                    gsap.from(panel, {
                        y: 16,
                        autoAlpha: 0,
                        duration: 0.48,
                        ease: 'power3.out',
                        clearProps: 'transform,opacity,visibility',
                        scrollTrigger: { trigger: panel, start: 'top 88%', once: true },
                    });
                },
            );
            root.querySelectorAll<HTMLElement>('.rank-meter > span').forEach((meter) => {
                gsap.from(meter, {
                    scaleX: 0,
                    transformOrigin: 'left',
                    duration: 0.82,
                    ease: 'power3.out',
                    scrollTrigger: { trigger: meter, start: 'top 91%', once: true },
                });
            });
        },
        { scope: dashboardRef },
    );

    useGSAP(
        () => {
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            const root = dashboardRef.current;
            if (!root || !recentDecisions) return;
            const freshRows: HTMLElement[] = [];
            const changedRows: HTMLElement[] = [];
            const decisionById = new Map(recentDecisions.map((decision) => [decision.message_id, decision]));
            root.querySelectorAll<HTMLElement>('.overview-analysis-row[data-motion-key]').forEach((row) => {
                const id = row.dataset.motionKey;
                const decision = id ? decisionById.get(id) : undefined;
                if (!id || !decision) return;
                const signature = [decision.status, decision.action, decision.reason].join('|');
                const previous = animatedDecisionStates.current.get(id);
                if (previous === undefined) freshRows.push(row);
                else if (previous !== signature) changedRows.push(row);
                animatedDecisionStates.current.set(id, signature);
            });
            if (freshRows.length) {
                gsap.from(freshRows, {
                    y: 22,
                    rotationX: -4,
                    transformPerspective: 900,
                    autoAlpha: 0,
                    duration: 0.56,
                    stagger: 0.075,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                });
            }
            changedRows.forEach((row) => {
                gsap.fromTo(
                    row,
                    { x: -5, backgroundColor: 'rgba(184,226,199,0.54)' },
                    {
                        x: 0,
                        backgroundColor: '',
                        duration: 0.78,
                        ease: 'power2.out',
                        clearProps: 'transform,backgroundColor',
                    },
                );
            });
        },
        { scope: dashboardRef, dependencies: [recentDecisions] },
    );

    useGSAP(
        () => {
            const root = dashboardRef.current;
            if (!root) return;
            const nextValues = new Map<string, number>();
            const freshRows: HTMLElement[] = [];
            const changedRows: Array<{ row: HTMLElement; previous: number; next: number }> = [];
            root.querySelectorAll<HTMLElement>('.ranking-row[data-rank-key]').forEach((row) => {
                const key = row.dataset.rankKey;
                const value = Number(row.dataset.motionValue ?? 0);
                if (!key || !Number.isFinite(value)) return;
                const previous = previousRankValues.current.get(key);
                if (rankMotionReady.current && previous === undefined) freshRows.push(row);
                else if (rankMotionReady.current && previous !== value)
                    changedRows.push({ row, previous: previous ?? 0, next: value });
                nextValues.set(key, value);
            });
            previousRankValues.current = nextValues;
            if (!rankMotionReady.current) {
                rankMotionReady.current = true;
                return;
            }
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            if (freshRows.length) {
                gsap.from(freshRows, {
                    x: 20,
                    y: 8,
                    autoAlpha: 0,
                    duration: 0.48,
                    stagger: 0.06,
                    ease: 'power3.out',
                    clearProps: 'transform,opacity,visibility',
                });
            }
            changedRows.forEach(({ row, previous, next }) => {
                const meter = row.querySelector<HTMLElement>('.rank-meter > span');
                if (!meter || next <= 0) return;
                gsap.fromTo(
                    meter,
                    { scaleX: previous / next, transformOrigin: 'left' },
                    { scaleX: 1, duration: 0.72, ease: 'power3.out', clearProps: 'transform' },
                );
                gsap.fromTo(
                    row,
                    { backgroundColor: 'rgba(184,226,199,0.4)' },
                    { backgroundColor: '', duration: 0.9, ease: 'power2.out', clearProps: 'backgroundColor' },
                );
            });
        },
        { scope: dashboardRef, dependencies: [leaderboards.topChannels, leaderboards.topUsers] },
    );

    useEffect(() => {
        const root = dashboardRef.current;
        const previous = previousStats.current;
        const before = [
            previous.totalMessages,
            previous.activeUsers,
            previous.activeChannels,
            previous.deletedVerdicts,
            previous.cleanVerdicts,
        ];
        const after = [
            stats.totalMessages,
            stats.activeUsers,
            stats.activeChannels,
            stats.deletedVerdicts,
            stats.cleanVerdicts,
        ];
        previousStats.current = stats;
        if (!root || before.every((value, index) => value === after[index])) return;
        // The intro counter tween captured the initial numbers; finishing it
        // before live tweens start stops it from overwriting newer values.
        introTimeline.current?.progress(1).kill();
        introTimeline.current = null;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const nodes = root.querySelectorAll<HTMLElement>('.stat-value, .hero-cell-value');
        const activeTweens: gsap.core.Tween[] = [];
        after.forEach((value, index) => {
            if (value === before[index]) return;
            const node = nodes[index];
            if (!node) return;
            const visibleValue = Number(node.textContent?.replace(/\D/g, '') ?? before[index]);
            const counter = { value: Number.isFinite(visibleValue) ? visibleValue : before[index] };
            activeTweens.push(
                gsap.to(counter, {
                    value,
                    duration: 0.78,
                    ease: 'power2.out',
                    onUpdate: () => {
                        node.textContent = formatNumber(Math.round(counter.value));
                    },
                }),
            );
            const color = gsap.getProperty(node, 'color');
            activeTweens.push(
                gsap.fromTo(
                    node,
                    { color: '#3df2b2', scale: 1.03 },
                    { color, scale: 1, duration: 0.9, ease: 'power2.out', clearProps: 'color,transform' },
                ),
            );
        });
        return () => activeTweens.forEach((tween) => tween.kill());
    }, [
        stats.totalMessages,
        stats.activeUsers,
        stats.activeChannels,
        stats.deletedVerdicts,
        stats.cleanVerdicts,
        formatNumber,
    ]);

    useEffect(() => {
        const next = { clean: cleanAngle, deleted: deletedAngle, total: totalVerdicts ? 360 : 0 };
        const previous = previousVerdictAngles.current;
        previousVerdictAngles.current = next;
        if (!previous) return;
        if (previous.clean === next.clean && previous.deleted === next.deleted && previous.total === next.total) return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const segments = dashboardRef.current?.querySelectorAll<HTMLElement>('.spectrum-seg');
        if (!segments?.length) return;
        const tween = gsap.fromTo(
            segments,
            { scaleX: 0.86, transformOrigin: 'left center' },
            { scaleX: 1, duration: 0.9, stagger: 0.06, ease: 'power3.out', clearProps: 'transform' },
        );
        return () => {
            tween.kill();
        };
    }, [cleanAngle, deletedAngle, totalVerdicts]);

    useEffect(() => {
        const root = dashboardRef.current;
        if (previousAxisTop.current === null) {
            previousAxisTop.current = axisTop;
            previousActivity.current = activity;
            return;
        }
        const previous = previousActivity.current;
        const previousTop = previousAxisTop.current;
        previousActivity.current = activity;
        previousAxisTop.current = axisTop;
        if (!root || previous === activity || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const previousCounts = new Map(previous.map((item) => [item.day, item.count]));
        const tweens: gsap.core.Tween[] = [];
        root.querySelectorAll<HTMLButtonElement>('.chart-bar-column').forEach((column) => {
            const day = column.dataset.day;
            const oldCount = day ? previousCounts.get(day) : undefined;
            const newItem = activity.find((item) => item.day === day);
            if (!newItem) return;
            const previousRatio = oldCount === undefined ? 0 : (oldCount / previousTop) * 100;
            const targetRatio = (newItem.count / axisTop) * 100;
            if (previousRatio === targetRatio) return;
            tweens.push(
                gsap.fromTo(
                    column,
                    { '--bar-height': previousRatio + '%' },
                    {
                        '--bar-height': targetRatio + '%',
                        duration: 0.72,
                        delay: Math.max(0, activity.indexOf(newItem)) * 0.012,
                        ease: 'power3.out',
                    },
                ),
            );
        });
        const trace = root.querySelector<SVGPathElement>('.chart-trace path');
        if (trace) {
            const length = trace.getTotalLength();
            tweens.push(
                gsap.fromTo(
                    trace,
                    { strokeDasharray: length, strokeDashoffset: length },
                    { strokeDasharray: length, strokeDashoffset: 0, duration: 0.92, ease: 'power2.inOut' },
                ),
            );
        }
        return () => tweens.forEach((tween) => tween.kill());
    }, [activity, axisTop]);

    useEffect(() => {
        let disposed = false;
        let inFlight = false;
        let refreshQueued = false;
        let controller: AbortController | null = null;

        function requestRefresh() {
            if (disposed) return;
            if (inFlight) {
                refreshQueued = true;
                return;
            }
            void loadDecisions();
        }

        async function loadDecisions() {
            inFlight = true;
            controller = new AbortController();
            if (!hasDecisions.current) setDecisionsLoading(true);
            else setDecisionsRefreshing(true);
            setDecisionsError('');
            try {
                const response = await fetch('/api/v1/moderation/verdicts?limit=5', { signal: controller.signal });
                if (!response.ok) throw new Error(t('dashboard.recentFailed'));
                const data = (await response.json()) as { items: RecentDecision[] };
                if (!disposed) {
                    hasDecisions.current = true;
                    setRecentDecisions(data.items);
                }
            } catch (cause) {
                if (!disposed) setDecisionsError(cause instanceof Error ? cause.message : t('dashboard.recentFailed'));
            } finally {
                inFlight = false;
                if (!disposed) {
                    setDecisionsLoading(false);
                    setDecisionsRefreshing(false);
                    if (refreshQueued) {
                        refreshQueued = false;
                        requestRefresh();
                    }
                }
            }
        }

        refreshDecisionsRef.current = requestRefresh;
        requestRefresh();
        return () => {
            disposed = true;
            controller?.abort();
            refreshDecisionsRef.current = () => {};
        };
    }, [t]);

    // Targeted JSON refreshes instead of an Inertia partial reload, so the page
    // shell and its animations stay untouched while the readouts update.
    const overviewLoader = useCoalescedLoader(async (signal) => {
        try {
            const [nextStats, nextActivity, nextLeaderboards] = await Promise.all([
                fetchJson<DashboardProps['stats']>('/api/v1/dashboard/stats', signal),
                fetchJson<DashboardProps['activity']>('/api/v1/dashboard/activity?days=14', signal),
                fetchJson<DashboardProps['leaderboards']>('/api/v1/dashboard/leaderboards?limit=10', signal),
            ]);
            if (signal.aborted) return;
            setStats(nextStats);
            setActivity(nextActivity);
            setLeaderboards(nextLeaderboards);
            setOverviewError('');
        } catch {
            if (!signal.aborted) setOverviewError(t('common.realtimeFailed'));
        }
    }, 250);

    const bumpDecisionRevision = (id: string | null) => {
        if (!id) return;
        setDecisionRevisions((previous) => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }));
    };

    useMessageEvents({
        onCreated: () => overviewLoader.schedule(),
        onUpdated: () => overviewLoader.schedule(),
        onDeleted: () => overviewLoader.schedule(),
        onAnalyzed: (event) => {
            overviewLoader.schedule();
            bumpDecisionRevision(event.message_id);
            refreshDecisionsRef.current();
        },
        onAction: (event) => {
            overviewLoader.schedule();
            bumpDecisionRevision(event.message_id);
            refreshDecisionsRef.current();
        },
    });

    return (
        <>
            <Head title={t('dashboard.title')} />
            <div className="page-stack dashboard-page" ref={dashboardRef}>
                <PageHeading
                    eyebrow={t('dashboard.eyebrow')}
                    title={t('dashboard.heading')}
                    intro={t('dashboard.intro')}
                    actions={
                        <>
                            <AllTimeLabel>{t('dashboard.allTime')}</AllTimeLabel>
                            <Link href="/moderation" className="button button-primary">
                                {t('dashboard.openModeration')} <ArrowRight size={15} />
                            </Link>
                        </>
                    }
                />
                {overviewError && (
                    <ErrorBanner
                        message={overviewError}
                        retryLabel={t('common.retry')}
                        disabled={overviewLoader.loading}
                        onRetry={() => {
                            setOverviewError('');
                            overviewLoader.runNow();
                        }}
                    />
                )}

                {overviewLoader.loading && <LoadingStatus />}
                <section
                    aria-busy={overviewLoader.loading}
                    className="hero-readout"
                    aria-label={t('dashboard.statMessages')}
                >
                    <div className="hero-main">
                        <div className="hero-label">
                            <Gauge size={14} aria-hidden />
                            {t('dashboard.statMessages')}
                        </div>
                        <div className="mega">
                            <span className="stat-value">{formatNumber(stats.totalMessages)}</span>
                        </div>
                        <p className="hero-note">{t('dashboard.statMessagesNote')}</p>
                    </div>
                    <div className="hero-side">
                        <div className="hero-cell">
                            <div className="hero-cell-top">
                                {t('dashboard.statMembers')}
                                <Users size={16} aria-hidden />
                            </div>
                            <div>
                                <span className="hero-cell-value">{formatNumber(stats.activeUsers)}</span>
                                <div className="hero-cell-note">{t('dashboard.statMembersNote')}</div>
                            </div>
                        </div>
                        <div className="hero-cell">
                            <div className="hero-cell-top">
                                {t('dashboard.statChannels')}
                                <Hash size={16} aria-hidden />
                            </div>
                            <div>
                                <span className="hero-cell-value">{formatNumber(stats.activeChannels)}</span>
                                <div className="hero-cell-note">{t('dashboard.statChannelsNote')}</div>
                            </div>
                        </div>
                        <div className="hero-cell tone-danger">
                            <div className="hero-cell-top">
                                {t('dashboard.statFlagged')}
                                <Trash2 size={16} aria-hidden />
                            </div>
                            <div>
                                <span className="hero-cell-value">{formatNumber(stats.deletedVerdicts)}</span>
                                <div className="hero-cell-note">{t('dashboard.statFlaggedNote')}</div>
                            </div>
                        </div>
                        <div className="hero-cell">
                            <div className="hero-cell-top">
                                {t('dashboard.legendClean')}
                                <ShieldCheck size={16} aria-hidden />
                            </div>
                            <div>
                                <span className="hero-cell-value">{formatNumber(stats.cleanVerdicts)}</span>
                                <div className="hero-cell-note">
                                    {totalVerdicts
                                        ? `${cleanPercent}% · ${t('dashboard.ringClean', { count: formatNumber(totalVerdicts) })}`
                                        : t('dashboard.ringEmpty')}
                                </div>
                            </div>
                        </div>
                    </div>
                </section>

                <div className="overview-charts">
                    <section className="panel activity-panel">
                        <PanelHeading
                            kicker={t('dashboard.activityKicker')}
                            title={t('dashboard.activityTitle')}
                            aside={
                                <span className="chart-legend">
                                    <span /> {t('dashboard.activityLegend')}
                                </span>
                            }
                        />
                        <div className="activity-summary">
                            <strong>{formatNumber(totalActivity)}</strong>
                            <span>{tn('dashboard.activitySummary', totalActivity)}</span>
                            {selected && (
                                <div className="chart-selection">
                                    {formatDay(selected.day)} <b>{formatNumber(selected.count)}</b>
                                </div>
                            )}
                        </div>
                        <div
                            className={`activity-chart ${days.length === 0 ? 'activity-chart-empty' : ''}`}
                            role="group"
                            aria-label={t('dashboard.activityAria')}
                        >
                            <div className="chart-y-axis">
                                {yTicks.map((value, index) => (
                                    <span key={value} style={{ top: `${(index / (yTicks.length - 1)) * 100}%` }}>
                                        {formatNumber(value)}
                                    </span>
                                ))}
                            </div>
                            <div
                                className={'chart-plot ' + (focusedIndex >= 0 ? 'chart-plot-focused' : '')}
                                style={
                                    {
                                        '--chart-focus-x':
                                            focusedIndex >= 0 ? ((focusedIndex + 0.5) / days.length) * 100 + '%' : '0%',
                                    } as CSSProperties
                                }
                            >
                                {days.length === 0 && (
                                    <div className="chart-no-data">{t('dashboard.activityEmpty')}</div>
                                )}
                                <div className="chart-grid" aria-hidden>
                                    {[0, 1, 2, 3, 4].map((line) => (
                                        <span key={line} />
                                    ))}
                                </div>
                                {days.length > 1 && (
                                    <svg
                                        className="chart-trace"
                                        viewBox="0 0 100 100"
                                        preserveAspectRatio="none"
                                        aria-hidden="true"
                                    >
                                        <path d={tracePath} />
                                        <circle
                                            className="chart-trace-marker"
                                            cx={((days.length - 0.5) / days.length) * 100}
                                            cy={100 - ((days[days.length - 1]?.count ?? 0) / axisTop) * 100}
                                            r="1.55"
                                        />
                                    </svg>
                                )}
                                <div className="chart-bars">
                                    {days.map((item, index) => (
                                        <button
                                            type="button"
                                            key={item.day}
                                            data-day={item.day}
                                            className={`chart-bar-column ${index === days.length - 1 ? 'chart-bar-current' : ''} ${activeDay === item.day ? 'chart-bar-selected' : ''}`}
                                            style={
                                                {
                                                    '--bar-height': `${(item.count / axisTop) * 100}%`,
                                                } as CSSProperties
                                            }
                                            onMouseEnter={() => setHoveredDay(item.day)}
                                            onMouseLeave={() => setHoveredDay(null)}
                                            onFocus={() => setFocusedDay(item.day)}
                                            onBlur={() => setFocusedDay(null)}
                                            onClick={() =>
                                                setPinnedDay((current) => (current === item.day ? null : item.day))
                                            }
                                            aria-pressed={pinnedDay === item.day}
                                            aria-label={tn('dashboard.barAria', item.count, {
                                                day: formatDay(item.day),
                                            })}
                                        >
                                            <span className="chart-bar" />
                                            <span className="chart-x-label">
                                                {index === 0 ||
                                                index === days.length - 1 ||
                                                (index % 3 === 0 && index < days.length - 2)
                                                    ? formatDay(item.day)
                                                    : ''}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                                <div className="chart-scan" aria-hidden="true" />
                            </div>
                        </div>
                        <div className="chart-caption">
                            <span>
                                <span className="status-dot status-good" /> {t('dashboard.activityCaption')}
                            </span>
                            <Link href="/messages">
                                {t('dashboard.exploreArchive')} <ArrowRight size={13} />
                            </Link>
                        </div>
                    </section>

                    <section className="panel verdict-panel">
                        <PanelHeading
                            kicker={t('dashboard.verdictKicker')}
                            title={t('dashboard.verdictTitle')}
                            aside={<ShieldCheck size={19} className="muted-icon" />}
                        />
                        <div className="verdict-body">
                            <div className="verdict-share">
                                <strong>
                                    {totalVerdicts ? formatNumber(cleanPercent) : '—'}
                                    {totalVerdicts ? <em>%</em> : null}
                                </strong>
                                <span>
                                    {totalVerdicts
                                        ? t('dashboard.ringClean', { count: formatNumber(totalVerdicts) })
                                        : t('dashboard.ringEmpty')}
                                </span>
                            </div>
                            <div
                                className="spectrum"
                                role="img"
                                aria-label={`${t('dashboard.legendClean')} ${cleanPercent}% · ${t('dashboard.legendDeleted')} · ${t('dashboard.legendError')}`}
                            >
                                {stats.cleanVerdicts > 0 && (
                                    <span
                                        className="spectrum-seg spectrum-seg-good"
                                        style={{ '--seg-grow': stats.cleanVerdicts } as CSSProperties}
                                    />
                                )}
                                {stats.deletedVerdicts > 0 && (
                                    <span
                                        className="spectrum-seg spectrum-seg-danger"
                                        style={{ '--seg-grow': stats.deletedVerdicts } as CSSProperties}
                                    />
                                )}
                                {stats.errorVerdicts > 0 && (
                                    <span
                                        className="spectrum-seg spectrum-seg-error"
                                        style={{ '--seg-grow': stats.errorVerdicts } as CSSProperties}
                                    />
                                )}
                                {totalVerdicts === 0 && <span className="spectrum-empty" />}
                            </div>
                        </div>
                        <div className="verdict-legend">
                            {[
                                { label: t('dashboard.legendClean'), value: stats.cleanVerdicts, tone: 'good' },
                                { label: t('dashboard.legendDeleted'), value: stats.deletedVerdicts, tone: 'danger' },
                                { label: t('dashboard.legendError'), value: stats.errorVerdicts, tone: 'error' },
                            ].map((item) => (
                                <div key={item.label}>
                                    <span>
                                        <i className={`status-dot status-${item.tone}`} />
                                        {item.label}
                                    </span>
                                    <strong>{formatNumber(item.value)}</strong>
                                    <small>
                                        {totalVerdicts
                                            ? `${formatNumber(Number(((item.value / totalVerdicts) * 100).toFixed(1)))}%`
                                            : '—'}
                                    </small>
                                </div>
                            ))}
                        </div>
                        <div className="panel-footnote overview-analysis-explanation">
                            <p>
                                {t('dashboard.footnoteSummary', {
                                    clean: formatNumber(stats.cleanVerdicts),
                                    total: formatNumber(totalVerdicts),
                                    percent: cleanPercent,
                                })}
                            </p>
                            <p>{t('dashboard.footnoteBasis')}</p>
                            <p>{t('dashboard.footnoteDeleted')}</p>
                        </div>
                    </section>
                </div>

                <section className="panel overview-analysis-panel">
                    <PanelHeading
                        kicker={t('dashboard.recentKicker')}
                        title={t('dashboard.recentTitle')}
                        aside={
                            <Link href="/moderation" className="text-button">
                                {t('dashboard.allDecisions')} <ArrowRight size={14} />
                            </Link>
                        }
                    />
                    <p className="overview-analysis-intro">{t('dashboard.recentIntro')}</p>
                    {decisionsError && (
                        <ErrorBanner
                            message={`${decisionsError}${recentDecisions ? t('dashboard.recentStale') : ''}`}
                            retryLabel={t('common.retry')}
                            disabled={decisionsLoading || decisionsRefreshing}
                            onRetry={() => refreshDecisionsRef.current()}
                        />
                    )}
                    {(decisionsLoading || decisionsRefreshing) && (
                        <LoadingStatus label={decisionsLoading ? t('dashboard.recentLoading') : undefined} />
                    )}
                    <div className="overview-analysis-list" aria-busy={decisionsLoading || decisionsRefreshing}>
                        {decisionsLoading && <ListSkeleton rows={2} />}
                        {recentDecisions?.map((decision) => {
                            const badge = dashboardStatusBadge(t, decision.status);
                            return (
                                <article
                                    key={decision.message_id}
                                    className="overview-analysis-row"
                                    data-motion-key={decision.message_id}
                                >
                                    <div className="overview-analysis-header">
                                        <div>
                                            <strong>{decision.username}</strong>
                                            <time dateTime={new Date(decision.created_at).toISOString()}>
                                                {formatDateTime(decision.created_at)}
                                            </time>
                                        </div>
                                        <span className={`badge badge-${badge.tone}`}>{badge.label}</span>
                                    </div>
                                    <p className="overview-analysis-body">
                                        {decision.content
                                            ? readableText(decision.content) || (
                                                  <span className="record-meta">
                                                      {contentText(
                                                          decision.content,
                                                          t('dashboard.noContent'),
                                                          t('common.encryptedText'),
                                                      )}
                                                  </span>
                                              )
                                            : t('dashboard.noContent')}
                                    </p>
                                    <AnalysisSummary
                                        messageId={decision.message_id}
                                        status={decision.status}
                                        reason={decision.reason}
                                        analysis={decision.analysis}
                                        confidence={decision.confidence}
                                        categories={decision.categories}
                                        action={decision.action}
                                        aiStatus={decision.ai_status}
                                        refreshKey={decisionRevisions[decision.message_id] ?? 0}
                                    />
                                </article>
                            );
                        })}
                    </div>
                    {recentDecisions?.length === 0 && !decisionsLoading && !decisionsError && (
                        <EmptyState
                            icon={ShieldCheck}
                            title={t('dashboard.recentEmptyTitle')}
                            body={t('dashboard.recentEmptyBody')}
                        />
                    )}
                </section>

                <div className="overview-rankings">
                    <section className="panel ranking-panel">
                        <PanelHeading
                            kicker={t('dashboard.channelsKicker')}
                            title={t('dashboard.channelsTitle')}
                            aside={
                                <span className="count-label">
                                    {tn('dashboard.channelsCount', leaderboards.topChannels.length)}
                                </span>
                            }
                        />
                        <div className="ranking-columns">
                            <span>{t('dashboard.channelColumn')}</span>
                            <span>{t('dashboard.messageColumn')}</span>
                        </div>
                        {leaderboards.topChannels.map((channel, index) => (
                            <Link
                                href={`/messages?channelId=${encodeURIComponent(channel.channelId)}`}
                                className="ranking-row"
                                data-rank-key={'channel:' + channel.channelId}
                                data-motion-value={channel.messageCount}
                                key={channel.channelId}
                            >
                                <span className="rank-index">{String(index + 1).padStart(2, '0')}</span>
                                <span className="channel-glyph">
                                    <Hash size={16} />
                                </span>
                                <div className="rank-main">
                                    <strong>{channel.name}</strong>
                                    <div className="rank-meter">
                                        <span
                                            style={{
                                                width: `${(channel.messageCount / maxChannel) * 100}%`,
                                            }}
                                        />
                                    </div>
                                </div>
                                <span className="rank-value">{formatNumber(channel.messageCount)}</span>
                                <ArrowRight size={14} className="rank-arrow" />
                            </Link>
                        ))}
                        {leaderboards.topChannels.length === 0 && (
                            <EmptyState
                                compact
                                icon={Hash}
                                title={t('dashboard.channelsEmptyTitle')}
                                body={t('dashboard.channelsEmptyBody')}
                            />
                        )}
                        <Link href="/messages" className="panel-bottom-link">
                            {t('dashboard.browseMessages')} <ArrowRight size={14} />
                        </Link>
                    </section>
                    <section className="panel ranking-panel">
                        <PanelHeading
                            kicker={t('dashboard.membersKicker')}
                            title={t('dashboard.membersTitle')}
                            aside={
                                <span className="count-label">
                                    {tn('dashboard.membersCount', leaderboards.topUsers.length)}
                                </span>
                            }
                        />
                        <div className="ranking-columns">
                            <span>{t('dashboard.memberColumn')}</span>
                            <span>{t('dashboard.messageColumn')}</span>
                        </div>
                        {leaderboards.topUsers.map((user, index) => (
                            <div
                                className="ranking-row"
                                data-rank-key={'member:' + user.userId}
                                data-motion-value={user.messageCount}
                                key={user.userId}
                            >
                                <span className="rank-index">{String(index + 1).padStart(2, '0')}</span>
                                <RecordAvatar name={user.username} index={index} />
                                <div className="rank-main">
                                    <strong>{user.username}</strong>
                                    <div className="rank-meter">
                                        <span style={{ width: `${(user.messageCount / maxUser) * 100}%` }} />
                                    </div>
                                </div>
                                <span className="rank-value">{formatNumber(user.messageCount)}</span>
                            </div>
                        ))}
                        {leaderboards.topUsers.length === 0 && (
                            <EmptyState
                                compact
                                icon={Users}
                                title={t('dashboard.membersEmptyTitle')}
                                body={t('dashboard.membersEmptyBody')}
                            />
                        )}
                        <div className="panel-bottom-note">{t('dashboard.rankingNote')}</div>
                    </section>
                </div>
                <div className="overview-note">
                    <ShieldCheck size={15} />
                    <span>{t('dashboard.note')}</span>
                    <Link href="/moderation">
                        {t('dashboard.viewDecisions')} <ArrowRight size={13} />
                    </Link>
                </div>
            </div>
        </>
    );
}
