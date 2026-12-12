import { Link } from '@inertiajs/react';

export default function ErrorPage({ status }: { status: number }) {
    return (
        <div className="flex min-h-dvh flex-col items-center justify-center bg-(--canvas-base) px-4 text-center">
            <div className="font-mono text-xs uppercase tracking-widest text-(--text-muted)">
                Signal Desk
            </div>
            <h1 className="mt-2 font-mono text-5xl font-bold text-(--text-primary)">{status}</h1>
            <p className="mt-3 text-sm text-(--text-secondary)">
                Halaman tidak ditemukan atau terjadi kesalahan pada server.
            </p>
            <Link
                href="/dashboard"
                className="mt-6 rounded-[2px] bg-(--lime) px-4 py-2 font-mono text-xs font-semibold text-(--lime-ink)"
            >
                Kembali ke Overview
            </Link>
        </div>
    );
}
