import { ChevronDown, FileSearch, RefreshCw } from 'lucide-react';
import { useEchoPublic } from '@laravel/echo-react';
import { useEffect, useId, useRef, useState } from 'react';
import { formatDateTime, formatNumber } from '@/lib/format';

interface AnalysisSummaryProps {
    messageId: string;
    status: string | null;
    reason?: string | null;
    analysis?: string | null;
    confidence?: number | null;
    categories?: string[];
    action?: string | null;
    aiStatus?: string | null;
}

interface Attempt {
    attempt: number;
    outcome: string;
    error: string | null;
    duration_ms: number | null;
    created_at: number;
}

interface EnforcementAction {
    id: string;
    action_type: string;
    reason: string | null;
    status: string;
    error: string | null;
    created_at: number;
    executed_at: number | null;
}

interface MessageAnalysis {
    id: string;
    verdict_status: string | null;
    verdict_reason: string | null;
    verdict_analysis: string | null;
    verdict_confidence: number | null;
    verdict_evidence: string[];
    verdict_categories: string[];
    verdict_flags: string[];
    verdict_action: string | null;
    verdict_created_at: number | null;
    verdict_model: string | null;
    verdict_duration_ms: number | null;
    verdict_policy_version: string | null;
    ai_status: string;
    attempts: number;
    next_attempt_at: number | null;
    last_error: string | null;
    ai_analyzed_at: number | null;
    deleted_at: number | null;
    analysis_attempts: Attempt[];
    actions: EnforcementAction[];
}

export function actionLabel(action: string | null | undefined) {
    switch (action) {
        case 'clean':
            return 'Tidak ada tindakan moderasi';
        case 'delete_message':
            return 'Hapus pesan';
        case 'reset_nickname':
            return 'Reset nickname';
        default:
            return action?.replaceAll('_', ' ') || 'Belum ada rekomendasi tindakan';
    }
}

function outcomeLabel(outcome: string) {
    const labels: Record<string, string> = {
        success: 'Analisis selesai',
        llm_error: 'Layanan AI gagal merespons',
        parse_error: 'Hasil AI tidak valid',
        abandoned: 'Proses terhenti',
        duplicate: 'Percobaan duplikat',
        executed: 'Berhasil dijalankan',
        pending: 'Menunggu eksekusi',
        failed: 'Eksekusi gagal',
        skipped: 'Tindakan dilewati',
    };
    return labels[outcome] || outcome.replaceAll('_', ' ');
}

function analysisState(status: string | null, aiStatus?: string | null) {
    if (status === 'error')
        return 'Analisis belum menghasilkan keputusan yang valid. Lihat detail proses untuk mengetahui kegagalan yang tercatat.';
    if (status)
        return 'Alasan belum tercatat untuk keputusan ini. Nilai keyakinan tidak dapat menggantikan penjelasan keputusan.';
    switch (aiStatus) {
        case 'pending':
            return 'Pesan masih dalam antrean. Belum ada hasil atau alasan keputusan dari AI.';
        case 'claimed':
            return 'Pesan sedang dianalisis. Hasil dan alasan akan tersedia setelah proses selesai.';
        case 'retry_wait':
            return 'Analisis menunggu percobaan ulang. Belum ada keputusan final; detail proses memuat kegagalan yang tercatat.';
        case 'dead':
            return 'Analisis belum berhasil dan masuk pemulihan otomatis. Belum ada keputusan final.';
        case 'skipped':
            return 'Pesan tidak diproses lebih lanjut. Belum ada alasan keputusan AI yang tercatat.';
        case 'analyzed':
            return 'Proses ditandai selesai, tetapi keputusan dan alasannya belum tersedia pada catatan ini.';
        default:
            return 'Belum ada analisis yang tercatat untuk pesan ini.';
    }
}

export function AnalysisSummary({
    messageId,
    status,
    reason,
    analysis,
    confidence,
    categories = [],
    action,
    aiStatus,
}: AnalysisSummaryProps) {
    const [open, setOpen] = useState(false);
    const [details, setDetails] = useState<MessageAnalysis | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const requestRef = useRef<AbortController | null>(null);
    const expandedRef = useRef(false);
    const regionId = useId();

    useEffect(() => () => requestRef.current?.abort(), []);

    async function loadDetails() {
        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        setLoading(true);
        setError('');
        try {
            const response = await fetch(`/api/v1/messages/${encodeURIComponent(messageId)}`, {
                signal: controller.signal,
            });
            if (!response.ok)
                throw new Error(
                    response.status === 404
                        ? 'Detail pesan tidak tersedia atau sudah tidak tersimpan.'
                        : 'Detail analisis belum dapat dimuat. Coba lagi.',
                );
            const data = (await response.json()) as MessageAnalysis;
            if (!controller.signal.aborted) setDetails(data);
        } catch (cause) {
            if (!controller.signal.aborted)
                setError(cause instanceof Error ? cause.message : 'Detail analisis belum dapat dimuat.');
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    }

    // An open receipt follows the refreshed record; closed receipts never fetch in the background.
    useEffect(() => {
        setDetails(null);
        if (expandedRef.current) void loadDetails();
    }, [messageId, status, reason, analysis, confidence, action, aiStatus]);

    useEchoPublic<{ message_id: string | null }>('gmw', 'moderation_action', (event) => {
        if (expandedRef.current && event.message_id === messageId) void loadDetails();
    });
    useEchoPublic<{ message_id: string }>('gmw', 'message_analyzed', (event) => {
        if (expandedRef.current && event.message_id === messageId) void loadDetails();
    });
    useEchoPublic<{ id: string }>('gmw', 'message_updated', (event) => {
        if (expandedRef.current && event.id === messageId) void loadDetails();
    });
    useEchoPublic<{ id: string }>('gmw', 'message_deleted', (event) => {
        if (expandedRef.current && event.id === messageId) void loadDetails();
    });

    const currentStatus = details ? details.verdict_status : status;
    const currentAiStatus = details ? details.ai_status : aiStatus;
    const recordedReason = (details ? details.verdict_reason : reason)?.trim();
    const recordedAnalysis = (details ? details.verdict_analysis : analysis)?.trim();
    const currentConfidence = details ? details.verdict_confidence : confidence;
    const currentCategories = details?.verdict_categories ?? categories;
    const currentAction = details ? details.verdict_action : action;
    const previousDecision = Boolean(
        currentStatus && currentStatus !== 'error' && currentAiStatus && currentAiStatus !== 'analyzed',
    );
    const hasConfidence =
        currentStatus &&
        currentStatus !== 'error' &&
        typeof currentConfidence === 'number' &&
        Number.isFinite(currentConfidence);
    const evidence = details?.verdict_evidence ?? [];
    const attempts = details?.analysis_attempts ?? [];
    const actions = details?.actions ?? [];

    function toggleDetails() {
        const next = !open;
        expandedRef.current = next;
        setOpen(next);
        if (next) void loadDetails();
    }

    return (
        <section
            className={`analysis-receipt ${currentStatus === 'error' ? 'analysis-receipt-error' : ''}`}
            aria-label="Penjelasan analisis"
        >
            <div className="analysis-reason">
                <div className="analysis-section-label">
                    <FileSearch size={14} />
                    <strong>
                        {previousDecision
                            ? 'Alasan keputusan sebelumnya'
                            : currentStatus
                              ? 'Alasan keputusan'
                              : 'Status analisis'}
                    </strong>
                    <span className="analysis-source">
                        {recordedReason
                            ? 'Tercatat dari analisis'
                            : recordedAnalysis
                              ? 'Dari uraian analisis'
                              : 'Penjelasan belum tersedia'}
                    </span>
                </div>
                {previousDecision && (
                    <p className="analysis-previous-note">
                        Keputusan ini berasal dari analisis sebelumnya. {analysisState(null, currentAiStatus)} Alasan
                        dan keyakinan di bawah belum berlaku sebagai hasil pemeriksaan terbaru.
                    </p>
                )}
                <p>{recordedReason || recordedAnalysis || analysisState(currentStatus, currentAiStatus)}</p>
            </div>
            <div className="analysis-facts">
                <div>
                    <span>Kategori</span>
                    <strong>
                        {currentCategories.length
                            ? currentCategories.map((category) => category.replaceAll('_', ' ')).join(', ')
                            : currentStatus === 'clean'
                              ? 'Tidak ada kategori pelanggaran tercatat'
                              : 'Belum tercatat'}
                    </strong>
                </div>
                <div>
                    <span>{previousDecision ? 'Rekomendasi sebelumnya' : 'Rekomendasi AI'}</span>
                    <strong>
                        {currentStatus === 'error'
                            ? 'Belum ada rekomendasi valid'
                            : currentStatus
                              ? actionLabel(currentAction)
                              : 'Menunggu hasil analisis'}
                    </strong>
                </div>
            </div>
            {hasConfidence && (
                <p className="analysis-confidence">
                    {previousDecision ? 'Keyakinan analisis sebelumnya' : 'Keyakinan model'}{' '}
                    <strong>{Math.round(Math.min(1, Math.max(0, currentConfidence)) * 100)}%</strong> · Perkiraan model,
                    bukan bukti pelanggaran atau jaminan kebenaran.
                </p>
            )}
            <button
                type="button"
                className="analysis-expand"
                aria-expanded={open}
                aria-controls={regionId}
                onClick={toggleDetails}
            >
                <span>{open ? 'Tutup detail' : 'Lihat bukti & riwayat proses'}</span>
                <ChevronDown size={15} className={open ? 'analysis-chevron-open' : ''} />
            </button>
            {open && (
                <div id={regionId} className="analysis-details" aria-busy={loading}>
                    {loading && (
                        <p className="analysis-detail-loading" role="status">
                            <RefreshCw size={13} className="animate-spin" /> Memuat catatan analisis…
                        </p>
                    )}
                    {error && (
                        <div className="analysis-detail-error" role="alert">
                            <p>{error}</p>
                            <button type="button" className="text-button" onClick={() => void loadDetails()}>
                                Coba lagi
                            </button>
                        </div>
                    )}
                    {details && (
                        <>
                            <div className="analysis-detail-section">
                                <h4>Uraian analisis</h4>
                                <p>{recordedAnalysis || 'Uraian analisis tidak tersimpan untuk catatan ini.'}</p>
                            </div>
                            <div className="analysis-detail-section">
                                <h4>Bukti yang dicatat AI</h4>
                                {evidence.length > 0 ? (
                                    <ul className="analysis-evidence">
                                        {evidence.map((item, index) => (
                                            <li key={`${index}-${item}`}>
                                                <blockquote>{item}</blockquote>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p>
                                        Tidak ada kutipan bukti yang tersimpan. Ini bukan bukti bahwa pesan aman atau
                                        melanggar.
                                    </p>
                                )}
                            </div>
                            <div className="analysis-detail-section">
                                <h4>Hasil tindakan bot</h4>
                                <p className="analysis-detail-note">
                                    Rekomendasi AI dan tindakan yang benar-benar dijalankan dicatat terpisah.
                                </p>
                                {actions.length > 0 ? (
                                    <ol className="analysis-history">
                                        {actions.map((item) => (
                                            <li key={item.id}>
                                                <div className="analysis-history-title">
                                                    <strong>{actionLabel(item.action_type)}</strong>
                                                    <span
                                                        className={`badge ${item.status === 'executed' ? 'badge-good' : item.status === 'failed' ? 'badge-danger' : 'badge-neutral'}`}
                                                    >
                                                        {outcomeLabel(item.status)}
                                                    </span>
                                                </div>
                                                <p>
                                                    <b>Alasan tindakan:</b>{' '}
                                                    {item.reason?.trim() || 'Alasan tindakan tidak tersimpan.'}
                                                </p>
                                                {item.error && (
                                                    <p className="analysis-error-text">Kendala: {item.error}</p>
                                                )}
                                                <small>
                                                    Dicatat {formatDateTime(item.created_at)}
                                                    {item.executed_at
                                                        ? ` · Eksekusi ${formatDateTime(item.executed_at)}`
                                                        : ' · Waktu eksekusi belum tercatat'}
                                                </small>
                                            </li>
                                        ))}
                                    </ol>
                                ) : (
                                    <p>
                                        Belum ada catatan eksekusi bot untuk pesan ini.
                                        {details.deleted_at
                                            ? ' Pesan tercatat telah dihapus, tetapi pelakunya tidak dapat dipastikan dari catatan eksekusi ini.'
                                            : ''}
                                    </p>
                                )}
                            </div>
                            <div className="analysis-detail-section">
                                <h4>Riwayat percobaan analisis</h4>
                                {details.last_error && (
                                    <p className="analysis-error-text">Kendala terakhir: {details.last_error}</p>
                                )}
                                {attempts.length > 0 ? (
                                    <ol className="analysis-history">
                                        {attempts.map((attempt, index) => (
                                            <li key={`${attempt.attempt}-${attempt.created_at}-${index}`}>
                                                <div className="analysis-history-title">
                                                    <strong>Percobaan {formatNumber(attempt.attempt)}</strong>
                                                    <span>{outcomeLabel(attempt.outcome)}</span>
                                                </div>
                                                {attempt.error && <p>{attempt.error}</p>}
                                                <small>
                                                    {formatDateTime(attempt.created_at)}
                                                    {attempt.duration_ms != null
                                                        ? ` · ${formatNumber(attempt.duration_ms)} ms`
                                                        : ''}
                                                </small>
                                            </li>
                                        ))}
                                    </ol>
                                ) : (
                                    <p>Riwayat percobaan belum tersimpan untuk pesan ini.</p>
                                )}
                                {details.next_attempt_at &&
                                (details.ai_status === 'retry_wait' ||
                                    details.ai_status === 'pending' ||
                                    details.ai_status === 'dead') ? (
                                    <p className="analysis-detail-note">
                                        Jadwal proses tercatat: {formatDateTime(details.next_attempt_at)}. Waktu
                                        eksekusi mengikuti antrean dan pemulihan.
                                    </p>
                                ) : null}
                                <p className="analysis-detail-note">
                                    Menampilkan maksimal 10 percobaan dan 10 tindakan terbaru.
                                </p>
                            </div>
                            <details className="analysis-metadata">
                                <summary>Metadata analisis</summary>
                                <dl>
                                    <div>
                                        <dt>ID pesan</dt>
                                        <dd>{messageId}</dd>
                                    </div>
                                    <div>
                                        <dt>Diputuskan</dt>
                                        <dd>{formatDateTime(details.verdict_created_at)}</dd>
                                    </div>
                                    <div>
                                        <dt>Model</dt>
                                        <dd>{details.verdict_model || 'Tidak tercatat'}</dd>
                                    </div>
                                    <div>
                                        <dt>Durasi analisis</dt>
                                        <dd>
                                            {details.verdict_duration_ms != null
                                                ? `${formatNumber(details.verdict_duration_ms)} ms`
                                                : 'Tidak tercatat'}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>Versi kebijakan</dt>
                                        <dd>{details.verdict_policy_version || 'Tidak tercatat'}</dd>
                                    </div>
                                    <div>
                                        <dt>Penanda analisis</dt>
                                        <dd>{details.verdict_flags?.join(', ') || 'Tidak ada penanda tersimpan'}</dd>
                                    </div>
                                    <div>
                                        <dt>Percobaan</dt>
                                        <dd>
                                            {details.attempts != null
                                                ? formatNumber(details.attempts)
                                                : 'Tidak tercatat'}
                                        </dd>
                                    </div>
                                </dl>
                            </details>
                        </>
                    )}
                </div>
            )}
        </section>
    );
}
