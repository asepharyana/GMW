import { Link } from '@inertiajs/react';
import { LocaleForm } from '@/components/ui/controls';
import { Band, Hairline, Well } from '@/components/ui/surface';
import { WireLabel, Kicker, ChapterHead } from '@/components/ui/typography';
import { StatusDot } from '@/components/ui/status';
import { useI18n } from '@/lib/i18n/provider';

interface Props {
    laravelVersion: string;
}

export default function Welcome({ laravelVersion }: Props) {
    const { locale } = useI18n();
    const isId = locale === 'id';
    return (
        <>
            <Band>
                <ChapterHead id="welcome-heading">{isId ? 'Apa ini folio GMW' : 'What this folio is'}</ChapterHead>
                <p className="welcome-intro">
                    {isId
                        ? 'GMW adalah broadsheet audit untuk moderasi guild. Buka setiap chapter untuk meninjau pesan, keputusan, dan penegakan.'
                        : 'GMW is the audit broadsheet for guild moderation. Open each chapter to review messages, decisions, and enforcement.'}
                </p>
                <Hairline />
                <div className="welcome-links">
                    <Link href="/dashboard" className="welcome-link">
                        <StatusDot tone="ok" />
                        <span>{isId ? '01 Ringkasan' : '01 Overview'}</span>
                    </Link>
                    <Link href="/messages" className="welcome-link">
                        <StatusDot tone="info" aria-hidden="true" />
                        <span>{isId ? '02 Arsip pesan' : '02 Message archive'}</span>
                    </Link>
                    <Link href="/moderation" className="welcome-link">
                        <StatusDot tone="warn" aria-hidden="true" />
                        <span>{isId ? '03 Moderasi' : '03 Moderation'}</span>
                    </Link>
                </div>
                <Hairline />
                <div className="welcome-locale">
                    <Kicker>{isId ? 'Bahasa' : 'Locale'}</Kicker>
                    <LocaleForm locale={locale} csrfToken="" currentUrl="/welcome" />
                </div>
                <Hairline />
                <Well>
                    <div className="welcome-version">
                        <WireLabel>v{laravelVersion}</WireLabel>
                        <span className="welcome-build">· GMW Broadside Ledger · build folio</span>
                    </div>
                </Well>
            </Band>
        </>
    );
}
