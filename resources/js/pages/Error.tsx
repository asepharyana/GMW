import { Head, Link } from '@inertiajs/react';
import { ArrowLeft, Radio } from 'lucide-react';

export default function ErrorPage({ status }: { status: number }) {
    const missing = status === 404;
    return (
        <main className="error-page">
            <Head title={`${status} · Nous`} />
            <Link href="/dashboard" className="error-brand">
                <Radio size={21} />
                <strong>NOUS</strong>
            </Link>
            <div className="error-code">{status}</div>
            <div className="eyebrow">SIGNAL INTERRUPTED</div>
            <h1>{missing ? 'This page is off the map.' : 'The desk is temporarily unavailable.'}</h1>
            <p>
                {missing
                    ? 'The link may have moved, or the page may no longer exist.'
                    : 'Something went wrong while loading this page. Please try again in a moment.'}
            </p>
            <Link href="/dashboard" className="button button-primary">
                <ArrowLeft size={15} /> Back to overview
            </Link>
        </main>
    );
}
