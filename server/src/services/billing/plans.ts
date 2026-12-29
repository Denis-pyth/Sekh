import type {
  BillingCurrency,
  BillingInterval,
  PlanLimits,
  PlanTier,
  ReviewFormat,
} from '../../contracts/index.js';

export const GUEST_AI_CAPTURE_LIMIT = 2;
export const GUEST_AI_WINDOW_DAYS = 30;
export const GUEST_VOICE_MAX_SECONDS = 120; // 2 min
export const PRO_HOURLY_BURST_LIMIT = 40;
export const FREE_HOURLY_BURST_LIMIT = 20;
export const VOICE_PAIRING_WINDOW_MS = 15 * 60 * 1000; // 15 min: voice transcribe + compile = 1 AI capture

export const FREE_REPORT_FORMATS: ReviewFormat[] = ['standup_summary', 'activity_overview'];
export const ALL_REPORT_FORMATS: ReviewFormat[] = [
  'executive_appraisal',
  'promotion_packet',
  'resume_brag_sheet',
  'standup_summary',
  'activity_overview',
  'recommendation_letter',
];

export const PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
  free: {
    maxAiCapturesPerDay: 2,
    maxAiCapturesPerWeek: 5,
    maxVoiceSeconds: 180, // 3 min
    maxAiReportsPerMonth: 4,
    maxReportWindowDays: 30,
    allowedReportFormats: FREE_REPORT_FORMATS,
    allowedExports: ['markdown', 'json'],
    maxActiveIntegrations: 1,
  },
  pro: {
    maxAiCapturesPerDay: 15,
    maxAiCapturesPerWeek: 75,
    maxVoiceSeconds: 300, // 5 min
    maxAiReportsPerMonth: 50,
    maxReportWindowDays: null,
    allowedReportFormats: ALL_REPORT_FORMATS,
    allowedExports: ['markdown', 'json', 'pdf', 'word'],
    maxActiveIntegrations: 4,
  },
};

export interface CurrencyPriceSpec {
  currency: BillingCurrency;
  symbol: string;
  monthlyAmount: number;
  annualAmount: number;
  monthlyFormatted: string;
  annualFormatted: string;
  annualMonthlyEquivalent: string;
}

export const SUPPORTED_CURRENCIES: readonly BillingCurrency[] = ['USD', 'GBP', 'EUR', 'NGN'];

export const CURRENCY_PRICES: Record<BillingCurrency, CurrencyPriceSpec> = {
  USD: {
    currency: 'USD',
    symbol: '$',
    monthlyAmount: 9,
    annualAmount: 79,
    monthlyFormatted: '$9',
    annualFormatted: '$79',
    annualMonthlyEquivalent: '$6.58',
  },
  GBP: {
    currency: 'GBP',
    symbol: '£',
    monthlyAmount: 7,
    annualAmount: 62,
    monthlyFormatted: '£7',
    annualFormatted: '£62',
    annualMonthlyEquivalent: '£5.17',
  },
  EUR: {
    currency: 'EUR',
    symbol: '€',
    monthlyAmount: 8,
    annualAmount: 72,
    monthlyFormatted: '€8',
    annualFormatted: '€72',
    annualMonthlyEquivalent: '€6.00',
  },
  NGN: {
    currency: 'NGN',
    symbol: '₦',
    monthlyAmount: 7500,
    annualAmount: 65000,
    monthlyFormatted: '₦7,500',
    annualFormatted: '₦65,000',
    annualMonthlyEquivalent: '₦5,417',
  },
};

export function getPlanLimits(tier: PlanTier): PlanLimits {
  return PLAN_LIMITS[tier];
}

export function getPriceForInterval(
  currency: BillingCurrency,
  interval: BillingInterval
): number {
  const spec = CURRENCY_PRICES[currency];
  return interval === 'annual' ? spec.annualAmount : spec.monthlyAmount;
}

export function getPassDurationDays(interval: BillingInterval): number {
  return interval === 'annual' ? 365 : 30;
}

export function getCurrentMonthKey(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getUtcDayStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

export function getNextUtcDayResetIso(now = new Date()): string {
  const start = getUtcDayStart(now);
  return new Date(start.getTime() + 86_400_000).toISOString();
}

/** ISO week starts Monday 00:00 UTC */
export function getUtcWeekStart(now = new Date()): Date {
  const dayStart = getUtcDayStart(now);
  const daysSinceMonday = (dayStart.getUTCDay() + 6) % 7;
  return new Date(dayStart.getTime() - daysSinceMonday * 86_400_000);
}

export function getNextUtcWeekResetIso(now = new Date()): string {
  const weekStart = getUtcWeekStart(now);
  return new Date(weekStart.getTime() + 7 * 86_400_000).toISOString();
}

export function getNextMonthResetIso(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return next.toISOString();
}

export function isSupportedCurrency(value: unknown): value is BillingCurrency {
  return typeof value === 'string' && (SUPPORTED_CURRENCIES as readonly string[]).includes(value);
}

export function isSupportedInterval(value: unknown): value is BillingInterval {
  return value === 'monthly' || value === 'annual';
}

export function diffIsoDaysInclusive(startDate: string, endDate: string): number {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.floor(Math.abs(end - start) / 86_400_000) + 1;
}
