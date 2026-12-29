import type {
  BillingCurrency,
  BillingInterval,
  BillingMode,
  PlanTier,
  SubscriptionStatus,
} from '../../contracts/index.js';

export interface CreateCheckoutParams {
  userId: string;
  userEmail: string;
  userName?: string | null;
  interval: BillingInterval;
  currency: BillingCurrency;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSessionResult {
  checkoutUrl: string;
  provider: string;
  reference?: string;
}

export interface PortalSessionParams {
  userId: string;
  userEmail?: string | null;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  returnUrl: string;
}

export interface PortalSessionResult {
  portalUrl: string;
}

export type NormalizedBillingAction =
  | 'activate_or_renew'
  | 'update'
  | 'cancel_scheduled'
  | 'revoke'
  | 'ignore';

export interface NormalizedBillingEvent {
  eventId: string;
  eventType: string;
  provider: string;
  action: NormalizedBillingAction;
  userId?: string | null;
  customerEmail?: string | null;
  plan: PlanTier;
  status: SubscriptionStatus;
  billingMode: BillingMode;
  interval?: BillingInterval;
  currency?: BillingCurrency;
  providerCustomerId?: string | null;
  providerSubscriptionId?: string | null;
  providerReference?: string | null;
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
  /** Used by fixed-term passes (e.g. NGN Bank Transfer: 30 or 365 days) */
  extendPassDays?: number;
  metadata?: Record<string, unknown>;
  rawPayload?: Record<string, unknown>;
}

export type RawHeaders = Record<string, string | string[] | undefined>;

/**
 * Provider-agnostic Strategy interface for payment gateways & Merchants of Record.
 * Implement this interface and register the provider in `registry.ts` to plug in
 * any gateway (Polar, Paystack, Paddle, Stripe, Flutterwave, etc.) with zero
 * schema or route changes and full backward compatibility for existing subscribers.
 */
export interface BillingProvider {
  readonly id: string;
  readonly displayName: string;
  readonly supportedCurrencies: readonly BillingCurrency[];
  readonly billingMode: BillingMode;
  readonly paymentMethodsLabel: string;

  /** Returns true when required API credentials/product IDs exist in env. */
  isConfigured(): boolean;

  /** Returns true when the provider supports a self-serve customer billing portal. */
  supportsPortal(): boolean;

  /** Creates a hosted checkout URL for upgrading to Pro. */
  createCheckout(params: CreateCheckoutParams): Promise<CheckoutSessionResult>;

  /** Generates a hosted billing management portal URL (if supported). */
  createPortalSession?(params: PortalSessionParams): Promise<PortalSessionResult>;

  /**
   * Optional server-side transaction verification by reference
   * (e.g. Paystack redirect callback fallback alongside webhooks).
   */
  verifyPayment?(reference: string): Promise<NormalizedBillingEvent | null>;

  /**
   * Verifies cryptographic webhook signature against the exact raw request body
   * and normalizes the provider payload into a provider-agnostic billing event.
   * Throws an Error if the signature is invalid or required headers are missing.
   */
  verifyAndParseWebhook(
    rawBody: Buffer,
    headers: RawHeaders
  ): Promise<NormalizedBillingEvent | null>;
}
