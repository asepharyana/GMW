import { Head, router } from '@inertiajs/react';
import { useEchoPublic } from '@laravel/echo-react';
import {
    Activity,
    ArrowDown,
    ArrowUpRight,
    Check,
    Clock3,
    ListFilter,
    RefreshCw,
    Shield,
    ShieldAlert,
    ShieldCheck,
    TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AnalysisSummary } from '@/components/AnalysisDetails';
import { Shell } from '@/layouts/Shell';
import { formatDateTime, formatNumber } from '@/lib/format';
import { useDebouncedCallback } from '@/lib/use-debounced-callback';

interface VerdictItem {
    message_id: string;
    status: string;
    ai_status?: string | null;
    reason: string | null;
    analysis?: string | null;
    confidence?: number | null;
    action: string | null;
    categories: string[];
    created_at: number;
    username: string;
    content: string;
}

interface ActionItem {
    id: string;
    message_id: string | null;
    action_type: string;
    reason: string | null;
    status: string;
    created_at: number;
    executed_at?: number | null;
    error?: string | null;
}

interface ModerationProps {
    stats: { total: number; deleted: number; clean: number; error: number };
    queue: { pending: number; claimed: number; retryWait: number; dead: number; analyzed: number };
    coverage: { total: number; completed: number; coverageRate: number };
    verdicts: { items: VerdictItem[]; nextCursor: string | null };
    actions: { items: ActionItem[] };
}

function verdictTone(status: string) {
    return status === 'deleted' ? 'danger' : status === 'clean' ? 'good' : status === 'error' ? 'error' : 'neutral';
}

function verdictLabel(status: string, action?: string | null) {
    if (status === 'deleted') return action === 'reset_nickname' ? 'Pelanggaran nama' : 'Pelanggaran terdeteksi';
    if (status === 'clean') return 'Tidak ada pelanggaran';
    if (status === 'error') return 'Analisis gagal';
    return status;
}

function actionPresentation(status: string) {
    const known: Record<string, { label: string; tone: string }> = {
        executed: { label: 'Terlaksana', tone: 'good' },
        success: { label: 'Berhasil', tone: 'good' },
        failed: { label: 'Gagal', tone: 'danger' },
        error: { label: 'Gagal', tone: 'danger' },
        pending: { label: 'Menunggu eksekusi', tone: 'warn' },
        planned: { label: 'Direncanakan', tone: 'neutral' },
        skipped: { label: 'Dilewati', tone: 'neutral' },
    };
    return known[status] ?? { label: status.replaceAll('_', ' '), tone: 'neutral' };
}

function actionLabel(action: string) {
    if (action === 'reset_nickname') return 'Reset nama panggilan';
    if (action === 'delete_message') return 'Hapus pesan';
    return action.replaceAll('_', ' ');
}

export default function Moderation({ stats, queue, coverage, verdicts, actions }: ModerationProps) {
    const [statusFilter, setStatusFilter] = useState('');
    const [displayedStatus, setDisplayedStatus] = useState('');
    const [verdictItems, setVerdictItems] = useState(verdicts.items);
    const [nextCursor, setNextCursor] = useState(verdicts.nextCursor);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [refreshAvailable, setRefreshAvailable] = useState(false);
    const requestRef = useRef<AbortController | null>(null);
    const requestNumber = useRef(0);
    const requestPending = useRef(false);
    const hasOlderPages = useRef(false);
    const statusRef = useRef('');
    const displayedStatusRef = useRef('');
    const failedRequest = useRef<{ status: string; cursor?: string } | null>(null);

    useEffect(() => () => requestRef.current?.abort(), []);

    async function loadVerdicts(status: string, cursor?: string) {
        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        const request = ++requestNumber.current;
        requestPending.current = true;
        setLoading(true);
        setError('');
        failedRequest.current = null;
        if (!cursor) setRefreshAvailable(false);
        try {
            const params = new URLSearchParams();
            if (status) params.set('status', status);
            if (cursor) params.set('cursor', cursor);
            const response = await fetch(`/api/v1/moderation/verdicts?${params}`, { signal: controller.signal });
            if (!response.ok) throw new Error('Verdicts could not be loaded. Please try again.');
            const data = (await response.json()) as ModerationProps['verdicts'];
            if (request !== requestNumber.current) return;
            setVerdictItems((previous) =>
                cursor
                    ? [...new Map([...previous, ...data.items].map((item) => [item.message_id, item])).values()]
                    : data.items,
            );
            setNextCursor(data.nextCursor);
            setDisplayedStatus(status);
            displayedStatusRef.current = status;
            hasOlderPages.current = Boolean(cursor);
        } catch (cause) {
            if (!controller.signal.aborted && request === requestNumber.current) {
                failedRequest.current = { status, cursor };
                setError(cause instanceof Error ? cause.message : 'Verdicts could not be loaded. Please try again.');
            }
        } finally {
            if (request === requestNumber.current) {
                requestPending.current = false;
                setLoading(false);
            }
        }
    }

    function refreshVerdicts() {
        if (hasOlderPages.current || requestPending.current || failedRequest.current) {
            setRefreshAvailable(true);
            return;
        }
        void loadVerdicts(statusRef.current);
    }

    function refreshAll() {
        router.reload({ only: ['stats', 'queue', 'coverage', 'actions'] });
        void loadVerdicts(statusRef.current);
    }

    // Coalesce a burst of realtime events into one reload plus one refetch.
    const reloadModeration = useDebouncedCallback(() => {
        router.reload({ only: ['stats', 'queue', 'coverage', 'actions'] });
        refreshVerdicts();
    });
    const reloadModerationStats = useDebouncedCallback(() => {
        router.reload({ only: ['stats', 'queue', 'coverage'] });
        refreshVerdicts();
    });

    useEchoPublic('gmw', 'moderation_action', reloadModeration);
    useEchoPublic('gmw', 'message_analyzed', reloadModerationStats);

    const statItems = [
        { label: 'Total keputusan', value: stats.total, note: 'Seluruh keputusan tercatat', icon: Shield, tone: '' },
        {
            label: 'Tanpa pelanggaran',
            value: stats.clean,
            note: 'Hasil analisis berstatus clean',
            icon: ShieldCheck,
            tone: 'good',
        },
        {
            label: 'Pelanggaran terdeteksi',
            value: stats.deleted,
            note: 'Keputusan moderasi; lihat jenis tindakan',
            icon: ShieldAlert,
            tone: 'danger',
        },
        {
            label: 'Analisis gagal',
            value: stats.error,
            note: 'Kegagalan analisis yang tercatat',
            icon: TriangleAlert,
            tone: 'error',
        },
    ];
    const stations = [
        {
            label: 'Menunggu',
            value: queue.pending,
            tone: 'muted',
            description: 'Pesan baru menunggu giliran analisis.',
        },
        {
            label: 'Dianalisis',
            value: queue.claimed,
            tone: 'good',
            description: 'Konten pesan sedang diperiksa oleh sistem.',
        },
        {
            label: 'Coba ulang',
            value: queue.retryWait,
            tone: 'warn',
            description: 'Percobaan berikutnya sedang dijadwalkan.',
        },
        {
            label: 'Pemulihan otomatis',
            value: queue.dead,
            tone: 'danger',
            description: 'Pesan berada dalam antrean pemulihan sistem.',
        },
        {
            label: 'Selesai dianalisis',
            value: queue.analyzed,
            tone: 'good',
            description: 'Pemeriksaan selesai; lihat keputusan untuk hasil dan alasannya.',
        },
    ];
    const filters = [
        { value: '', label: 'Semua keputusan', count: stats.total },
        { value: 'deleted', label: 'Pelanggaran', count: stats.deleted },
        { value: 'clean', label: 'Bersih', count: stats.clean },
        { value: 'error', label: 'Gagal', count: stats.error },
    ];
    const successRate = Math.min(100, Math.max(0, coverage.coverageRate));

    return (
        <Shell>
            <Head title="Moderasi — GMW" />
            <div className="page-stack">
                <div className="page-heading">
                    <div>
                        <span className="eyebrow">KEPUTUSAN JELAS. KONTEKS LENGKAP.</span>
                        <h1>
                            Moderasi<span className="heading-period">.</span>
                        </h1>
                        <p>Ikuti alur dari analisis ke tindakan, dengan alasan yang selalu terlihat.</p>
                    </div>
                    <div className="heading-actions">
                        <button type="button" className="button button-quiet" disabled={loading} onClick={refreshAll}>
                            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                            Refresh
                        </button>
                    </div>
                </div>
                <div className="stats-grid">
                    {statItems.map(({ label, value, note, icon: Icon, tone }) => (
                        <section key={label} className={`stat-card ${tone ? `stat-tone-${tone}` : ''}`}>
                            <div className="stat-topline">
                                <span className="stat-label">{label}</span>
                                <span className="stat-icon">
                                    <Icon size={17} strokeWidth={1.8} />
                                </span>
                            </div>
                            <div className="stat-value">{formatNumber(value)}</div>
                            <div className="stat-note">{note}</div>
                        </section>
                    ))}
                </div>

                <section className="panel queue-panel" aria-labelledby="pipeline-title">
                    <div className="panel-heading">
                        <div>
                            <div className="panel-kicker">ALUR ANALISIS</div>
                            <h2 className="panel-title" id="pipeline-title">
                                Status proses, bukan keputusan moderasi
                            </h2>
                        </div>
                        <span className="badge badge-neutral">
                            <Activity size={13} />
                            Antrean saat ini
                        </span>
                    </div>
                    <div className="queue-stations">
                        {stations.map((station) => (
                            <div key={station.label} className="queue-station">
                                <div className="record-meta">
                                    <span className={`status-dot status-${station.tone}`} />
                                    {station.label}
                                </div>
                                <strong className="queue-number">{formatNumber(station.value)}</strong>
                                <p className="queue-station-description">{station.description}</p>
                            </div>
                        ))}
                    </div>
                    <div className="queue-coverage">
                        <div className="coverage-heading">
                            <div>
                                <strong>Tingkat keberhasilan proses analisis</strong>
                                <span>
                                    Hasil sukses dari seluruh percobaan selama 7 hari; bukan persentase pesan aman.
                                </span>
                            </div>
                            <strong>{coverage.total > 0 ? `${successRate}%` : '—'}</strong>
                        </div>
                        <div
                            className="coverage-track"
                            role="meter"
                            aria-label="Persentase percobaan analisis berhasil selama 7 hari"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={successRate}
                        >
                            <div className="coverage-fill" style={{ width: `${successRate}%` }} />
                        </div>
                        <div className="coverage-label">
                            {formatNumber(coverage.completed)} percobaan berhasil dari {formatNumber(coverage.total)}{' '}
                            total percobaan. {formatNumber(Math.max(0, coverage.total - coverage.completed))} percobaan
                            tidak berakhir sukses. Satu pesan dapat memiliki lebih dari satu percobaan.
                        </div>
                    </div>
                </section>

                <div className="moderation-columns">
                    <section className="panel" aria-labelledby="verdict-title">
                        <div className="panel-heading">
                            <div>
                                <div className="panel-kicker">CATATAN KEPUTUSAN</div>
                                <h2 className="panel-title" id="verdict-title">
                                    Keputusan dan alasan analisis
                                </h2>
                            </div>
                            <ListFilter size={17} className="record-meta" />
                        </div>
                        <div className="filter-tabs" aria-label="Filter keputusan analisis">
                            {filters.map((filter) => (
                                <button
                                    key={filter.label}
                                    type="button"
                                    aria-pressed={statusFilter === filter.value}
                                    className={statusFilter === filter.value ? 'active' : ''}
                                    onClick={() => {
                                        statusRef.current = filter.value;
                                        setStatusFilter(filter.value);
                                        void loadVerdicts(filter.value);
                                    }}
                                >
                                    {filter.label}
                                    <span>{formatNumber(filter.count)}</span>
                                </button>
                            ))}
                        </div>
                        {refreshAvailable && (
                            <div className="refresh-banner" role="status">
                                <span>Keputusan baru tersedia.</span>
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={loading}
                                    onClick={() => void loadVerdicts(statusRef.current)}
                                >
                                    Refresh
                                    <ArrowUpRight size={14} />
                                </button>
                            </div>
                        )}
                        {error && (
                            <div className="error-banner" role="alert">
                                <span>
                                    {error}
                                    {displayedStatus !== statusFilter
                                        ? ' The previous filter results are still shown.'
                                        : ''}
                                </span>
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={loading}
                                    onClick={() => {
                                        const failed = failedRequest.current;
                                        if (failed) void loadVerdicts(failed.status, failed.cursor);
                                    }}
                                >
                                    Coba lagi
                                </button>
                            </div>
                        )}
                        <div className="records-toolbar">
                            <span>
                                Showing{' '}
                                {filters.find((filter) => filter.value === displayedStatus)?.label.toLowerCase() ??
                                    'verdicts'}
                                {loading && statusFilter !== displayedStatus
                                    ? ' · Loading selected filter; showing previous results'
                                    : ''}
                            </span>
                            <span>Terbaru dulu</span>
                        </div>
                        <div className="record-list" aria-busy={loading}>
                            {verdictItems.map((verdict, index) => {
                                const previous = Boolean(
                                    verdict.ai_status &&
                                    ['pending', 'claimed', 'retry_wait', 'dead', 'skipped'].includes(verdict.ai_status),
                                );
                                const tone = previous ? 'neutral' : verdictTone(verdict.status);
                                return (
                                    <article key={verdict.message_id} className="record-row">
                                        <div className={`record-avatar avatar-tone-${index % 5}`} aria-hidden>
                                            {verdict.username.slice(0, 2).toUpperCase()}
                                        </div>
                                        <div className="record-content">
                                            <div className="record-topline">
                                                <div className="record-topline-main">
                                                    <span className="record-author">{verdict.username}</span>
                                                    <time
                                                        className="record-meta"
                                                        dateTime={new Date(verdict.created_at).toISOString()}
                                                    >
                                                        {formatDateTime(verdict.created_at)}
                                                    </time>
                                                </div>
                                                <span className={`badge badge-${tone}`}>
                                                    <span
                                                        className={`status-dot status-${tone === 'neutral' ? 'muted' : tone}`}
                                                    />
                                                    {previous ? 'Keputusan sebelumnya: ' : ''}
                                                    {verdictLabel(verdict.status, verdict.action)}
                                                </span>
                                            </div>
                                            <p className="record-body">
                                                {verdict.content || (
                                                    <span className="record-meta">
                                                        Tidak ada teks · lampiran atau pesan sistem
                                                    </span>
                                                )}
                                            </p>
                                            <div className="record-footer">
                                                <span className="record-id">ID pesan: {verdict.message_id}</span>
                                            </div>
                                            <AnalysisSummary
                                                messageId={verdict.message_id}
                                                status={verdict.status}
                                                aiStatus={verdict.ai_status}
                                                reason={verdict.reason}
                                                analysis={verdict.analysis}
                                                confidence={verdict.confidence}
                                                categories={verdict.categories}
                                                action={verdict.action}
                                            />
                                        </div>
                                    </article>
                                );
                            })}
                            {verdictItems.length === 0 && (
                                <div className="empty-state">
                                    <ShieldCheck size={30} strokeWidth={1.4} />
                                    <h3>
                                        {displayedStatus
                                            ? 'Tidak ada hasil yang cocok'
                                            : 'Keputusan akan muncul di sini'}
                                    </h3>
                                    <p>
                                        {displayedStatus
                                            ? 'Pilih status lain untuk menelusuri log keputusan.'
                                            : 'Saat GMW meninjau pesan, setiap keputusan dan alasannya dicatat.'}
                                    </p>
                                </div>
                            )}
                        </div>
                        <div className="pagination-footer">
                            <span>
                                {loading
                                    ? 'Updating decisions…'
                                    : `${formatNumber(verdictItems.length)} verdicts loaded`}
                            </span>
                            {nextCursor ? (
                                <button
                                    type="button"
                                    className="button button-quiet"
                                    disabled={loading}
                                    onClick={() => void loadVerdicts(displayedStatusRef.current, nextCursor)}
                                >
                                    <ArrowDown size={14} />
                                    Muat sebelumnya
                                </button>
                            ) : (
                                <span className="record-meta">Akhir log</span>
                            )}
                        </div>
                    </section>

                    <aside className="panel" aria-labelledby="actions-title">
                        <div className="panel-heading">
                            <div>
                                <div className="panel-kicker">AUDIT EKSEKUSI</div>
                                <h2 className="panel-title" id="actions-title">
                                    Riwayat tindakan
                                </h2>
                                <p className="panel-subtitle">
                                    Keputusan AI dan keberhasilan eksekusi dicatat terpisah.
                                </p>
                            </div>
                        </div>
                        <div className="action-list">
                            {actions.items.map((action) => {
                                const presentation = actionPresentation(action.status);
                                return (
                                    <article key={action.id} className="action-row">
                                        <span className="action-icon">
                                            {presentation.tone === 'good' ? (
                                                <Check size={15} />
                                            ) : presentation.tone === 'danger' ? (
                                                <TriangleAlert size={15} />
                                            ) : (
                                                <Clock3 size={15} />
                                            )}
                                        </span>
                                        <div className="action-copy">
                                            <strong>{actionLabel(action.action_type)}</strong>
                                            <span className={`badge badge-${presentation.tone}`}>
                                                <span
                                                    className={`status-dot status-${presentation.tone === 'neutral' ? 'muted' : presentation.tone}`}
                                                />
                                                {presentation.label}
                                            </span>
                                            <p>
                                                <span className="action-reason-label">Alasan tindakan: </span>
                                                {action.reason?.trim() ||
                                                    'Alasan tindakan belum tersedia dalam catatan.'}
                                            </p>
                                            {action.error && (
                                                <p className="action-error">
                                                    <span className="action-reason-label">Kesalahan eksekusi: </span>
                                                    {action.error}
                                                </p>
                                            )}
                                            {action.message_id && (
                                                <span className="record-id">ID pesan: {action.message_id}</span>
                                            )}
                                            <div className="action-meta">
                                                <span className="action-time">
                                                    Dicatat{' '}
                                                    <time dateTime={new Date(action.created_at).toISOString()}>
                                                        {formatDateTime(action.created_at)}
                                                    </time>
                                                </span>
                                                <span className="action-time">
                                                    {action.executed_at ? (
                                                        <>
                                                            Dieksekusi{' '}
                                                            <time dateTime={new Date(action.executed_at).toISOString()}>
                                                                {formatDateTime(action.executed_at)}
                                                            </time>
                                                        </>
                                                    ) : (
                                                        'Waktu eksekusi belum tercatat'
                                                    )}
                                                </span>
                                            </div>
                                        </div>
                                    </article>
                                );
                            })}
                            {actions.items.length === 0 && (
                                <div className="empty-state empty-state-compact">
                                    <Shield size={27} strokeWidth={1.4} />
                                    <h3>Belum ada tindakan tercatat</h3>
                                    <p>
                                        Jenis tindakan, alasan, dan hasil eksekusi akan tampil ketika bot mencatat
                                        tindakan.
                                    </p>
                                </div>
                            )}
                        </div>
                        <div className="audit-note">
                            <Shield size={14} />
                            <span>Tampilan ini hanya untuk membaca. Tindakan moderasi dijalankan oleh bot.</span>
                        </div>
                    </aside>
                </div>
            </div>
        </Shell>
    );
}
