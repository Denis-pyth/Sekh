import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Check, Loader2, ArrowRight, ShieldCheck } from 'lucide-react';
import { ModalDialog } from './ModalDialog';
import { InlineNotice } from './InlineNotice';
import { useAuth } from '../hooks/useAuth';
import { useBilling } from '../hooks/useBilling';
import type { BillingCurrency, BillingInterval } from '../types/contracts';

const FREE_FEATURES = [
  'Unlimited manual notes, Journal & Reminders',
  'Cloud sync across devices',
  '2 AI captures / day (5 / week) — voice or text',
  '3-minute voice recordings',
  '4 AI reports / month (up to 30-day window)',
  'Standup summary & Activity overview reports',
  'Markdown (.md) & JSON exports',
  '1 active workspace integration',
];

const PRO_FEATURES = [
  'Everything in Free, plus:',
  '15 AI captures / day (75 / week) — voice & text',
  '5-minute voice recordings for long-shift braindumps',
  '50 AI reports / month · unlimited windows (3m, 6m, 1y, custom)',
  'All 5 formats: Performance review, Promotion packet & Resume achievements',
  '1-click Vector PDF & Word (.doc) exports',
  'All 4 workspace integrations simultaneously (Slack, Notion, Jira & Calendar)',
];

const CURRENCY_ORDER: BillingCurrency[] = ['USD', 'GBP', 'EUR', 'NGN'];

export function PricingModal() {
  const { isAuthenticated } = useAuth();
  const {
    status,
    isPro,
    capturesRemainingToday,
    capturesRemainingThisWeek,
    reportsRemainingThisMonth,
    preferredCurrency,
    setPreferredCurrency,
    upgradeModalOpen,
    upgradeContext,
    closeUpgradeModal,
    startCheckout,
    openBillingPortal,
  } = useBilling();

  const [interval, setInterval] = useState<BillingInterval>('annual');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (upgradeModalOpen) {
      setError(null);
      setSubmitting(false);
      if (upgradeContext?.defaultInterval) {
        setInterval(upgradeContext.defaultInterval);
      }
    }
  }, [upgradeModalOpen, upgradeContext?.defaultInterval]);

  const activeCatalog =
    status.catalog.find((c) => c.currency === preferredCurrency) || status.catalog[0];

  const isPass = activeCatalog?.billingMode === 'pass';
  const displayPrice =
    interval === 'annual'
      ? activeCatalog?.annualFormatted || '$79'
      : activeCatalog?.monthlyFormatted || '$9';
  const periodSuffix =
    interval === 'annual'
      ? isPass
        ? '/ year pass'
        : '/ year'
      : isPass
      ? '/ 30-day pass'
      : '/ month';

  const handleUpgrade = async () => {
    if (!activeCatalog) return;
    setError(null);
    setSubmitting(true);
    try {
      await startCheckout(interval, activeCatalog.currency);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Checkout is temporarily unavailable. Please try again shortly.'
      );
      setSubmitting(false);
    }
  };

  const handleManagePortal = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await openBillingPortal();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not open your billing portal right now.'
      );
      setSubmitting(false);
    }
  };

  return (
    <ModalDialog
      isOpen={upgradeModalOpen}
      onClose={closeUpgradeModal}
      title="SEKH Plans"
      description="Capture daily notes free forever. Upgrade to Pro for daily AI voice standups, full career reports, and all integrations."
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-5">
        {upgradeContext?.reason ? (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-[8px] bg-accent-bg border border-accent-border text-[13px] text-accent font-medium leading-snug"
          >
            {upgradeContext.reason}
          </div>
        ) : (
          <div className="px-3.5 py-2 rounded-[8px] bg-surface-2/60 border border-line-subtle flex flex-wrap items-center justify-between gap-2 text-[12.5px] sekh-tabular">
            <span className="text-ink-secondary">
              {!isAuthenticated ? (
                <>
                  Guest mode ·{' '}
                  <strong className="font-semibold text-ink">
                    {capturesRemainingToday} of {status.usage.aiCapturesDailyLimit}
                  </strong>{' '}
                  free {capturesRemainingToday === 1 ? 'try' : 'tries'} left
                </>
              ) : (
                <>
                  <strong className="font-semibold text-ink">
                    {isPro ? 'SEKH Pro' : 'Free plan'}
                  </strong>{' '}
                  · {capturesRemainingToday} left today · {capturesRemainingThisWeek} this week ·{' '}
                  {reportsRemainingThisMonth} reports left
                </>
              )}
            </span>
          </div>
        )}

        {/* Controls: Cadence + Currency */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="radiogroup"
            aria-label="Billing interval"
            className="inline-flex items-center p-0.5 rounded-[8px] bg-surface-2 border border-line"
          >
            <button
              type="button"
              role="radio"
              aria-checked={interval === 'monthly'}
              onClick={() => setInterval('monthly')}
              className={`px-3 py-1.5 rounded-[6px] text-[12.5px] transition-colors cursor-pointer ${
                interval === 'monthly'
                  ? 'bg-surface text-ink font-semibold shadow-sm'
                  : 'text-ink-muted hover:text-ink font-medium'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={interval === 'annual'}
              onClick={() => setInterval('annual')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-[12.5px] transition-colors cursor-pointer ${
                interval === 'annual'
                  ? 'bg-surface text-ink font-semibold shadow-sm'
                  : 'text-ink-muted hover:text-ink font-medium'
              }`}
            >
              <span>Annual</span>
              <span className="text-[11px] font-semibold text-accent">Save 27%</span>
            </button>
          </div>

          <div
            role="radiogroup"
            aria-label="Display currency"
            className="inline-flex items-center p-0.5 rounded-[8px] bg-surface-2 border border-line"
          >
            {CURRENCY_ORDER.map((code) => {
              const selected = preferredCurrency === code;
              return (
                <button
                  key={code}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setPreferredCurrency(code);
                    setError(null);
                  }}
                  className={`px-2.5 py-1.5 rounded-[6px] text-[12px] sekh-tabular transition-colors cursor-pointer ${
                    selected
                      ? 'bg-surface text-ink font-semibold shadow-sm'
                      : 'text-ink-muted hover:text-ink font-medium'
                  }`}
                >
                  {code}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2-Column Plan Comparison */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Free Tier */}
          <section className="rounded-[10px] bg-canvas border border-line p-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold text-ink">Free</h2>
                  {!isPro && isAuthenticated && (
                    <span className="text-[11.5px] font-medium text-ink-muted">Current plan</span>
                  )}
                </div>
                <p className="mt-2 flex items-baseline gap-1">
                  <span className="sekh-tabular text-[28px] font-semibold tracking-[-0.025em] text-ink leading-none">
                    {activeCatalog?.symbol || '$'}0
                  </span>
                  <span className="text-[12.5px] text-ink-muted">/ forever</span>
                </p>
                <p className="text-[12.5px] text-ink-secondary mt-1.5">
                  Build your daily proof-of-work habit and own your notes.
                </p>
              </div>

              <ul className="space-y-2 text-[13px] text-ink-secondary">
                {FREE_FEATURES.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check className="w-3.5 h-3.5 text-ink-muted shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            {!isAuthenticated ? (
              <Link
                to="/auth"
                onClick={closeUpgradeModal}
                className="w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink transition-colors"
              >
                <span>Sign in free</span>
              </Link>
            ) : (
              <button
                type="button"
                onClick={closeUpgradeModal}
                className="w-full min-h-[40px] px-4 py-2 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
              >
                {isPro ? 'Close' : 'Continue on Free'}
              </button>
            )}
          </section>

          {/* Pro Tier */}
          <section className="rounded-[10px] bg-surface border-[1.5px] border-accent p-5 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold text-ink">SEKH Pro</h2>
                  <span className="text-[11.5px] font-semibold text-accent">
                    {isPro ? 'Active' : 'Recommended'}
                  </span>
                </div>
                <p className="mt-2 flex items-baseline gap-1.5">
                  <span className="sekh-tabular text-[28px] font-semibold tracking-[-0.025em] text-ink leading-none">
                    {displayPrice}
                  </span>
                  <span className="text-[12.5px] text-ink-muted">{periodSuffix}</span>
                </p>
                <p className="text-[12.5px] text-ink-secondary mt-1.5">
                  {interval === 'annual' && activeCatalog ? (
                    <>
                      Equivalent to{' '}
                      <span className="sekh-tabular font-medium text-ink">
                        {activeCatalog.annualMonthlyEquivalent}/mo
                      </span>{' '}
                      · billed once per year.
                    </>
                  ) : isPass ? (
                    'Pay once for 30 days of Pro — no forced auto-renewal.'
                  ) : (
                    'Flexible monthly billing — cancel anytime.'
                  )}
                </p>
              </div>

              <ul className="space-y-2 text-[13px] text-ink-secondary">
                {PRO_FEATURES.map((item, idx) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check
                      className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                        idx === 0 ? 'text-ink-muted' : 'text-accent'
                      }`}
                      aria-hidden="true"
                    />
                    <span className={idx === 0 ? 'font-medium text-ink' : ''}>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5">
              {!isAuthenticated ? (
                <Link
                  to="/auth"
                  onClick={closeUpgradeModal}
                  className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[8px] bg-cta-bg hover:bg-accent-hover text-cta-fg text-[13.5px] font-semibold transition-colors"
                >
                  <span>Sign in free to upgrade</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </Link>
              ) : isPro && status.subscription?.canManagePortal ? (
                <button
                  type="button"
                  onClick={handleManagePortal}
                  disabled={submitting}
                  className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-ink text-[13.5px] font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                  <span>Manage subscription</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleUpgrade}
                  disabled={submitting}
                  className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[8px] bg-cta-bg hover:bg-accent-hover text-cta-fg text-[13.5px] font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      <span>Opening checkout…</span>
                    </>
                  ) : (
                    <>
                      <span>
                        {isPro
                          ? `Extend Pro pass (${displayPrice})`
                          : isPass
                          ? `Get ${interval === 'annual' ? '1-year' : '30-day'} Pro pass · ${displayPrice}`
                          : `Upgrade to Pro · ${displayPrice}`}
                      </span>
                      <ArrowRight className="w-4 h-4" aria-hidden="true" />
                    </>
                  )}
                </button>
              )}

              {activeCatalog && (
                <p className="text-[11.5px] text-ink-muted leading-relaxed">
                  {activeCatalog.paymentMethodsLabel}
                </p>
              )}
            </div>
          </section>
        </div>

        {error && (
          <InlineNotice
            tone="error"
            message={error}
            onDismiss={() => setError(null)}
            autoDismissMs={0}
          />
        )}

        <div className="pt-3 border-t border-line-subtle flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
            <span>Your notes stay exportable anytime · 7-day refund policy</span>
          </span>
          <Link
            to="/terms"
            onClick={closeUpgradeModal}
            className="hover:text-ink underline transition-colors"
          >
            Billing &amp; Refund Terms
          </Link>
        </div>
      </div>
    </ModalDialog>
  );
}
