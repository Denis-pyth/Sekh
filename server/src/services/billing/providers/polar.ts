import crypto from 'node:crypto';
import type {
  BillingCurrency,
  BillingInterval,
  SubscriptionStatus,
} from '../../../contracts/index.js';
import type {
  BillingProvider,
  CheckoutSessionResult,
  CreateCheckoutParams,
  NormalizedBillingEvent,
  PortalSessionParams,
  PortalSessionResult,
  RawHeaders,
} from '../types.js';
import { isSupportedCurrency } from '../plans.js';

const POLAR_PROD_API = 'https://api.polar.sh/v1';
const POLAR_SANDBOX_API = 'https://sandbox-api.polar.sh/v1';
const WEBHOOK_TOLERANCE_SECONDS = 300; // 5 minutes

function getHeader(headers: RawHeaders, name: string): string {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) return direct[0] || '';
  return typeof direct === 'string' ? direct : '';
}

function safeTimingEqualBase64(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Polar.sh Merchant of Record billing adapter (Global USD / GBP / EUR).
 * Uses Polar REST API v1 + Standard Webhooks HMAC-SHA256 verification (zero extra SDK deps).
 */
export class PolarBillingProvider implements BillingProvider {
  readonly id = 'polar';
  readonly displayName = 'Polar';
  readonly supportedCurrencies: readonly BillingCurrency[] = ['USD', 'GBP', 'EUR'];
  readonly billingMode = 'recurring' as const;
  readonly paymentMethodsLabel =
    'Card, Apple Pay, Google Pay, EU bank transfer (iDEAL / Bancontact) · Global tax handled';

  private getBaseUrl(): string {
    const env = (process.env.POLAR_ENV || 'production').trim().toLowerCase();
    return env === 'sandbox' ? POLAR_SANDBOX_API : POLAR_PROD_API;
  }

  private getAccessToken(): string {
    return (process.env.POLAR_ACCESS_TOKEN || '').trim();
  }

  private getWebhookSecret(): string {
    return (process.env.POLAR_WEBHOOK_SECRET || '').trim();
  }

  private getProductId(interval: BillingInterval, currency: BillingCurrency): string {
    const upperInterval = interval.toUpperCase();
    const specificKey = `POLAR_PRODUCT_ID_${upperInterval}_${currency}`;
    const genericKey = `POLAR_PRODUCT_ID_${upperInterval}`;
    return (process.env[specificKey] || process.env[genericKey] || '').trim();
  }

  isConfigured(): boolean {
    return Boolean(
      this.getAccessToken() &&
        (this.getProductId('monthly', 'USD') || this.getProductId('annual', 'USD'))
    );
  }

  supportsPortal(): boolean {
    return Boolean(this.getAccessToken());
  }

  async createCheckout(params: CreateCheckoutParams): Promise<CheckoutSessionResult> {
    const token = this.getAccessToken();
    const productId = this.getProductId(params.interval, params.currency);

    if (!token || !productId) {
      throw new Error(
        `Polar checkout is not fully configured for ${params.interval} (${params.currency}).`
      );
    }

    const body: Record<string, unknown> = {
      products: [productId],
      external_customer_id: params.userId,
      customer_email: params.userEmail,
      success_url: params.successUrl,
      return_url: params.cancelUrl,
      currency: params.currency.toLowerCase(),
      metadata: {
        userId: params.userId,
        plan: 'pro',
        interval: params.interval,
        currency: params.currency,
        app: 'sekh',
      },
    };
    if (params.userName) {
      body.customer_name = params.userName;
    }

    const response = await fetch(`${this.getBaseUrl()}/checkouts/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = (await response.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      detail?: unknown;
      error?: string;
    };

    if (!response.ok || !data.url) {
      console.error('[PolarBillingProvider] Checkout creation failed:', response.status, data);
      throw new Error('Could not initialize Polar checkout right now. Please try again shortly.');
    }

    return {
      checkoutUrl: data.url,
      provider: this.id,
      reference: data.id,
    };
  }

  async createPortalSession(params: PortalSessionParams): Promise<PortalSessionResult> {
    const token = this.getAccessToken();
    if (!token) {
      throw new Error('Polar billing portal is not configured on this server.');
    }

    const payload: Record<string, unknown> = params.providerCustomerId
      ? { customer_id: params.providerCustomerId }
      : { external_customer_id: params.userId };

    if (params.returnUrl) {
      payload.return_url = params.returnUrl;
    }

    const response = await fetch(`${this.getBaseUrl()}/customer-sessions/`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = (await response.json().catch(() => ({}))) as {
      customer_portal_url?: string;
    };

    if (!response.ok || !data.customer_portal_url) {
      console.error('[PolarBillingProvider] Portal session failed:', response.status, data);
      throw new Error('Could not open your billing portal right now. Please try again shortly.');
    }

    return { portalUrl: data.customer_portal_url };
  }

  /**
   * Standard Webhooks signature verification (HMAC-SHA256).
   * Supports both Polar's literal UTF-8 `polar_whs_...` secrets and legacy base64 `whsec_...` secrets.
   */
  private verifySignature(rawBody: Buffer, headers: RawHeaders): void {
    const secret = this.getWebhookSecret();
    if (!secret) {
      throw new Error('POLAR_WEBHOOK_SECRET is not configured.');
    }

    const webhookId = getHeader(headers, 'webhook-id');
    const webhookTimestamp = getHeader(headers, 'webhook-timestamp');
    const webhookSignature = getHeader(headers, 'webhook-signature');

    if (!webhookId || !webhookTimestamp || !webhookSignature) {
      throw new Error('Missing Standard Webhooks headers.');
    }

    const tsSeconds = Number(webhookTimestamp);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(tsSeconds) || Math.abs(nowSeconds - tsSeconds) > WEBHOOK_TOLERANCE_SECONDS) {
      throw new Error('Webhook timestamp outside allowed tolerance window.');
    }

    const signedContent = `${webhookId}.${webhookTimestamp}.${rawBody.toString('utf8')}`;

    // Build candidate HMAC keys for both Polar UTF-8 secrets and legacy base64 whsec_ secrets
    const keyCandidates: Buffer[] = [Buffer.from(secret, 'utf8')];
    if (secret.startsWith('whsec_')) {
      keyCandidates.push(Buffer.from(secret.slice('whsec_'.length), 'base64'));
    } else if (secret.startsWith('polar_whs_')) {
      const stripped = secret.slice('polar_whs_'.length);
      if (stripped) {
        keyCandidates.push(Buffer.from(stripped, 'base64'));
      }
    }

    const expectedSignatures = keyCandidates.map((key) =>
      crypto.createHmac('sha256', key).update(signedContent).digest('base64')
    );

    const passedSignatures = webhookSignature
      .split(/\s+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.startsWith('v1,'))
      .map((entry) => entry.slice(3));

    const matched = passedSignatures.some((sig) =>
      expectedSignatures.some((expected) => safeTimingEqualBase64(sig, expected))
    );

    if (!matched) {
      throw new Error('Invalid Polar webhook signature.');
    }
  }

  async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: RawHeaders
  ): Promise<NormalizedBillingEvent | null> {
    this.verifySignature(rawBody, headers);

    const event = JSON.parse(rawBody.toString('utf8')) as {
      type?: string;
      data?: Record<string, any>;
    };

    const eventType = event.type || '';
    const data = event.data || {};
    const webhookId = getHeader(headers, 'webhook-id') || `${eventType}:${data.id || Date.now()}`;

    const metadata = (data.metadata || {}) as Record<string, unknown>;
    const userId =
      (typeof metadata.userId === 'string' && metadata.userId) ||
      (typeof data.customer?.external_id === 'string' && data.customer.external_id) ||
      (typeof data.external_customer_id === 'string' && data.external_customer_id) ||
      null;

    const customerEmail =
      (typeof data.customer?.email === 'string' && data.customer.email) ||
      (typeof data.user?.email === 'string' && data.user.email) ||
      null;

    const rawCurrency = String(data.currency || metadata.currency || 'USD').toUpperCase();
    const currency: BillingCurrency = isSupportedCurrency(rawCurrency) ? rawCurrency : 'USD';

    const rawInterval = String(
      data.recurring_interval || metadata.interval || 'month'
    ).toLowerCase();
    const interval: BillingInterval =
      rawInterval === 'year' || rawInterval === 'annual' ? 'annual' : 'monthly';

    const periodStart = data.current_period_start ? new Date(data.current_period_start) : null;
    const periodEnd = data.current_period_end ? new Date(data.current_period_end) : null;
    const providerCustomerId =
      (typeof data.customer_id === 'string' && data.customer_id) ||
      (typeof data.customer?.id === 'string' && data.customer.id) ||
      null;

    if (
      eventType === 'subscription.created' ||
      eventType === 'subscription.active' ||
      eventType === 'subscription.updated'
    ) {
      const rawStatus = String(data.status || 'active').toLowerCase();
      const cancelAtPeriodEnd = Boolean(data.cancel_at_period_end);

      let status: SubscriptionStatus = 'active';
      let action: NormalizedBillingEvent['action'] = 'activate_or_renew';
      let plan: 'free' | 'pro' = 'pro';

      if (rawStatus === 'trialing') {
        status = 'trialing';
      } else if (rawStatus === 'past_due') {
        status = 'past_due';
        action = 'update';
      } else if (rawStatus === 'canceled' || rawStatus === 'unpaid') {
        const stillInPeriod = periodEnd ? periodEnd.getTime() > Date.now() : false;
        status = stillInPeriod ? 'canceled' : 'expired';
        action = stillInPeriod ? 'cancel_scheduled' : 'revoke';
        plan = stillInPeriod ? 'pro' : 'free';
      } else if (rawStatus === 'incomplete' || rawStatus === 'incomplete_expired') {
        status = 'incomplete';
        action = 'ignore';
        plan = 'free';
      } else if (cancelAtPeriodEnd) {
        status = 'canceled';
        action = 'cancel_scheduled';
      }

      return {
        eventId: webhookId,
        eventType,
        provider: this.id,
        action,
        userId,
        customerEmail,
        plan,
        status,
        billingMode: 'recurring',
        interval,
        currency,
        providerCustomerId,
        providerSubscriptionId: typeof data.id === 'string' ? data.id : null,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd,
        metadata,
        rawPayload: data,
      };
    }

    if (eventType === 'subscription.canceled') {
      const stillInPeriod = periodEnd ? periodEnd.getTime() > Date.now() : false;
      return {
        eventId: webhookId,
        eventType,
        provider: this.id,
        action: stillInPeriod ? 'cancel_scheduled' : 'revoke',
        userId,
        customerEmail,
        plan: stillInPeriod ? 'pro' : 'free',
        status: stillInPeriod ? 'canceled' : 'expired',
        billingMode: 'recurring',
        interval,
        currency,
        providerCustomerId,
        providerSubscriptionId: typeof data.id === 'string' ? data.id : null,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: true,
        metadata,
        rawPayload: data,
      };
    }

    if (eventType === 'subscription.revoked') {
      return {
        eventId: webhookId,
        eventType,
        provider: this.id,
        action: 'revoke',
        userId,
        customerEmail,
        plan: 'free',
        status: 'expired',
        billingMode: 'recurring',
        interval,
        currency,
        providerCustomerId,
        providerSubscriptionId: typeof data.id === 'string' ? data.id : null,
        currentPeriodEnd: new Date(),
        cancelAtPeriodEnd: false,
        metadata,
        rawPayload: data,
      };
    }

    if (eventType === 'order.paid') {
      const subId = typeof data.subscription_id === 'string' ? data.subscription_id : null;
      return {
        eventId: webhookId,
        eventType,
        provider: this.id,
        action: 'activate_or_renew',
        userId,
        customerEmail,
        plan: 'pro',
        status: 'active',
        billingMode: subId ? 'recurring' : 'pass',
        interval,
        currency,
        providerCustomerId,
        providerSubscriptionId: subId,
        providerReference: typeof data.id === 'string' ? data.id : null,
        extendPassDays: subId ? undefined : interval === 'annual' ? 365 : 30,
        metadata,
        rawPayload: data,
      };
    }

    return null;
  }
}
