import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useAuth } from './useAuth';
import { toFriendlyError } from '../lib/friendlyError';
import type {
  BillingCatalogOption,
  BillingCurrency,
  BillingInterval,
  BillingStatusResponse,
  CreateCheckoutResponse,
  ExportFormatKind,
  PlanLimits,
  PlanTier,
  ReviewFormat,
  VerifyPaymentResponse,
} from '../types/contracts';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const CURRENCY_STORAGE_KEY = 'sekh_billing_currency';

export const BILLING_UPDATED_EVENT = 'sekh:billing-updated';

export function emitBillingUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(BILLING_UPDATED_EVENT));
  }
}

export function formatResetCountdown(iso: string | null | undefined): string {
  if (!iso) return 'soon';
  const diffMs = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'soon';
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) return `in ${totalMinutes}m`;
  const totalHours = Math.ceil(diffMs / 3_600_000);
  if (totalHours < 24) return `in ${totalHours}h`;
  const days = Math.ceil(diffMs / 86_400_000);
  return days === 1 ? 'tomorrow' : `in ${days}d`;
}

export interface UpgradePromptContext {
  reason?: string;
  feature?: string;
  defaultInterval?: BillingInterval;
}

const DEFAULT_FREE_LIMITS: PlanLimits = {
  maxAiCapturesPerDay: 2,
  maxAiCapturesPerWeek: 5,
  maxVoiceSeconds: 180,
  maxAiReportsPerMonth: 4,
  maxReportWindowDays: 30,
  allowedReportFormats: ['standup_summary', 'activity_overview'],
  allowedExports: ['markdown', 'json'],
  maxActiveIntegrations: 1,
};

const DEFAULT_CATALOG: BillingCatalogOption[] = [
  {
    currency: 'USD',
    symbol: '$',
    monthlyAmount: 9,
    annualAmount: 79,
    monthlyFormatted: '$9',
    annualFormatted: '$79',
    annualMonthlyEquivalent: '$6.58',
    providerId: 'polar',
    providerName: 'Polar',
    checkoutAvailable: false,
    billingMode: 'recurring',
    paymentMethodsLabel: 'Card, Apple Pay, Google Pay, EU bank transfer · Global tax handled',
  },
  {
    currency: 'GBP',
    symbol: '£',
    monthlyAmount: 7,
    annualAmount: 62,
    monthlyFormatted: '£7',
    annualFormatted: '£62',
    annualMonthlyEquivalent: '£5.17',
    providerId: 'polar',
    providerName: 'Polar',
    checkoutAvailable: false,
    billingMode: 'recurring',
    paymentMethodsLabel: 'Card, Apple Pay, Google Pay, EU bank transfer · Global tax handled',
  },
  {
    currency: 'EUR',
    symbol: '€',
    monthlyAmount: 8,
    annualAmount: 72,
    monthlyFormatted: '€8',
    annualFormatted: '€72',
    annualMonthlyEquivalent: '€6.00',
    providerId: 'polar',
    providerName: 'Polar',
    checkoutAvailable: false,
    billingMode: 'recurring',
    paymentMethodsLabel: 'Card, Apple Pay, Google Pay, EU bank transfer · Global tax handled',
  },
  {
    currency: 'NGN',
    symbol: '₦',
    monthlyAmount: 7500,
    annualAmount: 65000,
    monthlyFormatted: '₦7,500',
    annualFormatted: '₦65,000',
    annualMonthlyEquivalent: '₦5,417',
    providerId: 'paystack',
    providerName: 'Paystack',
    checkoutAvailable: false,
    billingMode: 'pass',
    paymentMethodsLabel:
      'Pay with Bank Transfer, USSD, OPay, or Naira Card · 30-day or 1-year pass (no forced auto-debit)',
  },
];

const EUROZONE_TZ_PREFIXES = [
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Dublin',
  'Europe/Brussels',
  'Europe/Vienna',
  'Europe/Lisbon',
  'Europe/Helsinki',
  'Europe/Athens',
  'Europe/Luxembourg',
  'Europe/Bratislava',
  'Europe/Ljubljana',
  'Europe/Tallinn',
  'Europe/Riga',
  'Europe/Vilnius',
  'Europe/Malta',
  'Europe/Zagreb',
];

function detectInitialCurrency(): BillingCurrency {
  try {
    const saved = localStorage.getItem(CURRENCY_STORAGE_KEY);
    if (saved === 'USD' || saved === 'GBP' || saved === 'EUR' || saved === 'NGN') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const lang = (navigator.language || '').toUpperCase();
    if (tz === 'Africa/Lagos' || lang.endsWith('-NG')) return 'NGN';
    if (tz === 'Europe/London' || lang === 'EN-GB') return 'GBP';
    if (EUROZONE_TZ_PREFIXES.includes(tz)) return 'EUR';
  } catch {
    // ignore Intl errors
  }
  return 'USD';
}

function buildFallbackStatus(isAuthenticated: boolean): BillingStatusResponse {
  const now = new Date();
  const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const dayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysSinceMonday = (new Date(dayStartMs).getUTCDay() + 6) % 7;
  const dailyResetsAt = new Date(dayStartMs + 86_400_000).toISOString();
  const weeklyResetsAt = new Date(dayStartMs + (7 - daysSinceMonday) * 86_400_000).toISOString();
  const monthlyResetsAt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0)
  ).toISOString();

  return {
    tier: 'free',
    isPro: false,
    isAuthenticated,
    subscription: null,
    usage: {
      monthKey,
      aiCapturesUsedToday: 0,
      aiCapturesDailyLimit: 2,
      aiCapturesUsedThisWeek: 0,
      aiCapturesWeeklyLimit: isAuthenticated ? 5 : 2,
      aiReportsUsed: 0,
      aiReportsLimit: isAuthenticated ? 4 : 0,
      activeIntegrationsCount: 0,
      maxActiveIntegrations: isAuthenticated ? 1 : 0,
      maxVoiceSeconds: isAuthenticated ? 180 : 120,
      dailyResetsAt,
      weeklyResetsAt,
      monthlyResetsAt,
      isGuest: !isAuthenticated,
      guestWindowDays: isAuthenticated ? undefined : 30,
    },
    limits: DEFAULT_FREE_LIMITS,
    catalog: DEFAULT_CATALOG,
    defaultCurrency: 'USD',
    checkoutEnabled: false,
  };
}

interface BillingContextValue {
  status: BillingStatusResponse;
  loading: boolean;
  tier: PlanTier;
  isPro: boolean;
  maxVoiceSeconds: number;
  capturesRemainingToday: number;
  capturesRemainingThisWeek: number;
  effectiveCapturesRemainingNow: number;
  reportsRemainingThisMonth: number;
  preferredCurrency: BillingCurrency;
  setPreferredCurrency: (currency: BillingCurrency) => void;
  upgradeModalOpen: boolean;
  upgradeContext: UpgradePromptContext | null;
  openUpgradeModal: (context?: UpgradePromptContext) => void;
  closeUpgradeModal: () => void;
  refreshBilling: () => Promise<void>;
  startCheckout: (interval: BillingInterval, currency: BillingCurrency) => Promise<void>;
  verifyPayment: (provider: string, reference: string) => Promise<VerifyPaymentResponse>;
  openBillingPortal: () => Promise<void>;
  canUseReportFormat: (format: ReviewFormat) => boolean;
  canUseExport: (format: ExportFormatKind) => boolean;
  canUseReportSpan: (spanDays: number) => boolean;
}

const BillingContext = createContext<BillingContextValue | null>(null);

export function BillingProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, user, loading: authLoading } = useAuth();
  const [status, setStatus] = useState<BillingStatusResponse>(() =>
    buildFallbackStatus(isAuthenticated)
  );
  const [loading, setLoading] = useState(true);
  const [preferredCurrency, setPreferredCurrencyState] = useState<BillingCurrency>(
    detectInitialCurrency
  );
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [upgradeContext, setUpgradeContext] = useState<UpgradePromptContext | null>(null);

  const setPreferredCurrency = useCallback((currency: BillingCurrency) => {
    setPreferredCurrencyState(currency);
    try {
      localStorage.setItem(CURRENCY_STORAGE_KEY, currency);
    } catch {
      // ignore
    }
  }, []);

  const refreshBilling = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/billing/status`, {
        credentials: 'include',
      });
      if (!res.ok) {
        setStatus((prev) => ({ ...prev, isAuthenticated }));
        return;
      }
      const data = (await res.json()) as BillingStatusResponse;
      if (data && data.limits && data.usage) {
        setStatus(data);
      }
    } catch {
      // Offline / local-first: keep fallback state without blocking the app
      setStatus((prev) =>
        prev ? { ...prev, isAuthenticated } : buildFallbackStatus(isAuthenticated)
      );
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!authLoading) {
      void refreshBilling();
    }
  }, [authLoading, isAuthenticated, user?.id, refreshBilling]);

  useEffect(() => {
    const onUpdated = () => {
      void refreshBilling();
    };
    window.addEventListener(BILLING_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(BILLING_UPDATED_EVENT, onUpdated);
  }, [refreshBilling]);

  const openUpgradeModal = useCallback((context?: UpgradePromptContext) => {
    setUpgradeContext(context || null);
    setUpgradeModalOpen(true);
  }, []);

  const closeUpgradeModal = useCallback(() => {
    setUpgradeModalOpen(false);
  }, []);

  const startCheckout = useCallback(
    async (interval: BillingInterval, currency: BillingCurrency) => {
      const res = await fetch(`${API_BASE_URL}/api/billing/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ interval, currency }),
      }).catch(() => {
        throw new Error("Couldn't connect to checkout right now. Please try again shortly.");
      });

      const data = (await res.json().catch(() => ({}))) as Partial<CreateCheckoutResponse> & {
        error?: string;
        code?: string;
      };

      if (!res.ok || !data.checkoutUrl) {
        throw new Error(
          toFriendlyError(
            data.error,
            'Checkout is temporarily unavailable. Please try again in a moment.'
          )
        );
      }

      window.location.href = data.checkoutUrl;
    },
    []
  );

  const verifyPayment = useCallback(
    async (provider: string, reference: string): Promise<VerifyPaymentResponse> => {
      const res = await fetch(`${API_BASE_URL}/api/billing/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ provider, reference }),
      }).catch(() => {
        throw new Error("Couldn't verify your payment right now. Refresh in a moment.");
      });

      const data = (await res.json().catch(() => ({}))) as Partial<VerifyPaymentResponse> & {
        error?: string;
      };

      if (!res.ok) {
        throw new Error(
          toFriendlyError(data.error, 'Could not verify your payment right now.')
        );
      }

      await refreshBilling();
      return {
        verified: Boolean(data.verified),
        tier: data.tier || 'free',
        message: data.message || 'Billing status updated.',
      };
    },
    [refreshBilling]
  );

  const openBillingPortal = useCallback(async () => {
    const res = await fetch(`${API_BASE_URL}/api/billing/portal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    }).catch(() => {
      throw new Error("Couldn't open the billing portal right now. Please try again shortly.");
    });

    const data = (await res.json().catch(() => ({}))) as { portalUrl?: string; error?: string };
    if (!res.ok || !data.portalUrl) {
      throw new Error(
        toFriendlyError(data.error, 'Could not open your billing portal right now.')
      );
    }

    window.location.href = data.portalUrl;
  }, []);

  const canUseReportFormat = useCallback(
    (format: ReviewFormat) => status.limits.allowedReportFormats.includes(format),
    [status.limits.allowedReportFormats]
  );

  const canUseExport = useCallback(
    (format: ExportFormatKind) => status.limits.allowedExports.includes(format),
    [status.limits.allowedExports]
  );

  const canUseReportSpan = useCallback(
    (spanDays: number) =>
      status.limits.maxReportWindowDays === null || spanDays <= status.limits.maxReportWindowDays,
    [status.limits.maxReportWindowDays]
  );

  const capturesRemainingToday = Math.max(
    0,
    status.usage.aiCapturesDailyLimit - status.usage.aiCapturesUsedToday
  );
  const capturesRemainingThisWeek = Math.max(
    0,
    status.usage.aiCapturesWeeklyLimit - status.usage.aiCapturesUsedThisWeek
  );
  const effectiveCapturesRemainingNow = status.usage.isGuest
    ? capturesRemainingToday
    : Math.min(capturesRemainingToday, capturesRemainingThisWeek);
  const reportsRemainingThisMonth = Math.max(
    0,
    status.usage.aiReportsLimit - status.usage.aiReportsUsed
  );
  const maxVoiceSeconds = status.usage.maxVoiceSeconds || (isAuthenticated ? 180 : 120);

  const value = useMemo<BillingContextValue>(
    () => ({
      status,
      loading,
      tier: status.tier,
      isPro: status.isPro,
      maxVoiceSeconds,
      capturesRemainingToday,
      capturesRemainingThisWeek,
      effectiveCapturesRemainingNow,
      reportsRemainingThisMonth,
      preferredCurrency,
      setPreferredCurrency,
      upgradeModalOpen,
      upgradeContext,
      openUpgradeModal,
      closeUpgradeModal,
      refreshBilling,
      startCheckout,
      verifyPayment,
      openBillingPortal,
      canUseReportFormat,
      canUseExport,
      canUseReportSpan,
    }),
    [
      status,
      loading,
      maxVoiceSeconds,
      capturesRemainingToday,
      capturesRemainingThisWeek,
      effectiveCapturesRemainingNow,
      reportsRemainingThisMonth,
      preferredCurrency,
      setPreferredCurrency,
      upgradeModalOpen,
      upgradeContext,
      openUpgradeModal,
      closeUpgradeModal,
      refreshBilling,
      startCheckout,
      verifyPayment,
      openBillingPortal,
      canUseReportFormat,
      canUseExport,
      canUseReportSpan,
    ]
  );

  return <BillingContext.Provider value={value}>{children}</BillingContext.Provider>;
}

export function useBilling(): BillingContextValue {
  const ctx = useContext(BillingContext);
  if (!ctx) {
    throw new Error('useBilling must be used within a BillingProvider.');
  }
  return ctx;
}
