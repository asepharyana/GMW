import { Head, Link } from '@inertiajs/react';
import { ArrowRight } from 'lucide-react';
import { BrandMark } from '@/components/BrandMark';
import { Badge, ButtonLink, SectionHeading } from '@/components/ui';
import { useI18n } from '@/lib/i18n/provider';

const STEPS = [
    { title: 'welcome.step1Title', body: 'welcome.step1Body' },
    { title: 'welcome.step2Title', body: 'welcome.step2Body' },
    { title: 'welcome.step3Title', body: 'welcome.step3Body' },
    { title: 'welcome.step4Title', body: 'welcome.step4Body' },
    { title: 'welcome.step5Title', body: 'welcome.step5Body' },
] as const;

const PALETTE = [
    { tone: 'good', label: 'dashboard.legendClean' },
    { tone: 'danger', label: 'dashboard.legendDeleted' },
    { tone: 'error', label: 'dashboard.legendError' },
    { tone: 'warn', label: 'welcome.palettePending' },
] as const;

const LIMITS = ['welcome.limit1', 'welcome.limit2', 'welcome.limit3', 'welcome.limit4'] as const;

/** The legacy `laravelVersion` prop from welcome.rs is intentionally ignored. */
export default function Welcome() {
    const { t } = useI18n();

    return (
        <div className="welcome-page page-stack">
            <Head title={t('welcome.title')} />

            <section className="welcome-lead" aria-labelledby="welcome-heading">
                <h1 id="welcome-heading">{t('welcome.heading')}</h1>
                <p>{t('welcome.intro')}</p>
                <ButtonLink href="/dashboard" variant="primary" rightIcon={ArrowRight}>
                    {t('welcome.cta')}
                </ButtonLink>
            </section>

            <section className="welcome-flow rule-band" aria-labelledby="welcome-flow-title">
                <SectionHeading index="01" title={t('welcome.flowTitle')} id="welcome-flow-title" />
                <ol className="welcome-steps">
                    {STEPS.map((step, index) => (
                        <li className="welcome-step" key={step.title}>
                            <span className="welcome-step-index" aria-hidden="true">
                                {String(index + 1).padStart(2, '0')}
                            </span>
                            <div>
                                <h3>{t(step.title)}</h3>
                                <p>{t(step.body)}</p>
                            </div>
                        </li>
                    ))}
                </ol>
            </section>

            <div className="welcome-split split-band">
                <section className="welcome-palette" aria-labelledby="welcome-palette-title">
                    <SectionHeading
                        index="02"
                        title={t('welcome.paletteTitle')}
                        description={t('welcome.paletteNote')}
                        id="welcome-palette-title"
                    />
                    <ul className="welcome-palette-list">
                        {PALETTE.map((item) => (
                            <li key={item.label}>
                                <Badge tone={item.tone} dot>
                                    {t(item.label)}
                                </Badge>
                            </li>
                        ))}
                    </ul>
                </section>

                <section className="welcome-limits" aria-labelledby="welcome-limits-title">
                    <SectionHeading index="03" title={t('welcome.limitsTitle')} id="welcome-limits-title" />
                    <ol className="welcome-limits-list">
                        {LIMITS.map((key) => (
                            <li key={key}>{t(key)}</li>
                        ))}
                    </ol>
                </section>
            </div>

            <footer className="welcome-cta">
                <span className="welcome-cta-mark" aria-hidden="true">
                    <BrandMark size={32} />
                </span>
                <Link href="/dashboard" className="welcome-cta-link">
                    {t('welcome.cta')}
                    <ArrowRight size={18} aria-hidden="true" />
                </Link>
            </footer>
        </div>
    );
}
