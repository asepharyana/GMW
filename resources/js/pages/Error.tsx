import { Head, Link } from '@inertiajs/react';
import { ArrowLeft, Radio } from 'lucide-react';

export default function ErrorPage({ status }: { status: number }) {
    const missing = status === 404;
    return (
        <main className="error-page">
            <Head title={`${status} · GMW`} />
            <Link href="/dashboard" className="error-brand">
                <Radio size={21} />
                <strong>GMW</strong>
            </Link>
            <div className="error-code">{status}</div>
            <div className="eyebrow">SINYAL TERPUTUS</div>
            <h1>{missing ? 'Halaman ini tidak ditemukan.' : 'Dasbor sedang tidak tersedia.'}</h1>
            <p>
                {missing
                    ? 'Tautan mungkin sudah berpindah, atau halaman ini sudah tidak ada.'
                    : 'Terjadi kesalahan saat memuat halaman ini. Coba lagi sebentar lagi.'}
            </p>
            <Link href="/dashboard" className="button button-primary">
                <ArrowLeft size={15} /> Kembali ke ringkasan
            </Link>
        </main>
    );
}
