import type { BillingCatalogOption, BillingCurrency } from '../../contracts/index.js';
import type { BillingProvider } from './types.js';
import { CURRENCY_PRICES, SUPPORTED_CURRENCIES } from './plans.js';
import { PolarBillingProvider } from './providers/polar.js';
import { PaystackBillingProvider } from './providers/paystack.js';

/**
 * Dynamic Billing Provider Registry.
 * Every payment provider (active or legacy) stays registered so:
 *  1) Active checkout routing can be swapped via env vars anytime without code changes.
 *  2) Legacy subscribers' webhooks & billing portals keep working indefinitely.
 *  3) Adding Paddle, Stripe, Flutterwave, etc. is a single file + one registerBillingProvider() call.
 */
const providerRegistry = new Map<string, BillingProvider>();

export function registerBillingProvider(provider: BillingProvider): void {
  providerRegistry.set(provider.id.toLowerCase(), provider);
}

// Register built-in adapters
registerBillingProvider(new PolarBillingProvider());
registerBillingProvider(new PaystackBillingProvider());

export function getBillingProvider(providerId: string): BillingProvider | null {
  return providerRegistry.get(providerId.trim().toLowerCase()) || null;
}

export function listBillingProviders(): BillingProvider[] {
  return Array.from(providerRegistry.values());
}

/**
 * Resolves which provider should handle NEW checkouts for a given currency,
 * driven entirely by environment variables (never hardcoded in routes or UI).
 */
export function resolveProviderForCurrency(currency: BillingCurrency): BillingProvider {
  const perCurrencyEnv = process.env[`BILLING_PROVIDER_${currency}`]?.trim().toLowerCase();
  const railEnv =
    currency === 'NGN'
      ? (process.env.BILLING_PROVIDER_NGN || 'paystack').trim().toLowerCase()
      : (process.env.BILLING_PROVIDER_GLOBAL || 'polar').trim().toLowerCase();

  const desiredId = perCurrencyEnv || railEnv;
  const matched = getBillingProvider(desiredId);
  if (matched) return matched;

  // Fallback to first provider supporting this currency
  const byCurrency = listBillingProviders().find((p) => p.supportedCurrencies.includes(currency));
  if (byCurrency) return byCurrency;

  // Ultimate fallback: first registered provider
  const first = listBillingProviders()[0];
  if (!first) {
    throw new Error('No billing providers are registered.');
  }
  return first;
}

export function buildBillingCatalog(): BillingCatalogOption[] {
  return SUPPORTED_CURRENCIES.map((currency) => {
    const price = CURRENCY_PRICES[currency];
    const provider = resolveProviderForCurrency(currency);
    return {
      currency,
      symbol: price.symbol,
      monthlyAmount: price.monthlyAmount,
      annualAmount: price.annualAmount,
      monthlyFormatted: price.monthlyFormatted,
      annualFormatted: price.annualFormatted,
      annualMonthlyEquivalent: price.annualMonthlyEquivalent,
      providerId: provider.id,
      providerName: provider.displayName,
      checkoutAvailable: provider.isConfigured(),
      billingMode: provider.billingMode,
      paymentMethodsLabel: provider.paymentMethodsLabel,
    };
  });
}
