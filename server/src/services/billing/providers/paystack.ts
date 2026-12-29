import crypto from 'node:crypto';
import type { BillingCurrency, BillingInterval } from '../../../contracts/index.js';
import type {
  BillingProvider,
  CheckoutSessionResult,
  CreateCheckoutParams,
  NormalizedBillingEvent,
  RawHeaders,
} from '../types.js';
import { getPassDurationDays, getPriceForInterval } from '../plans.js';

const PAYSTACK_API_BASE = 'https://api.paystack.co';

function getHeader(headers: RawHeaders, name: string): string {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) return direct[0] || '';
  return typeof direct === 'string' ? direct : '';
}

function safeTimingEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Paystack billing adapter (Nigeria NGN — Pay with Bank Transfer, USSD, OPay, Cards).
 * Runs as a 30-day / 1-year Pro pass by default so customers can pay safely via Bank Transfer
 * without storing cards; also supports optional Paystack Plan codes for card auto-renewal.
 */
export class PaystackBillingProvider implements BillingProvider {
  readonly id = 'paystack';
  readonly displayName = 'Paystack';
  readonly supportedCurrencies: readonly BillingCurrency[] = ['NGN'];
  readonly billingMode = 'pass' as const;
  readonly paymentMethodsLabel =
    'Pay with Bank Transfer, USSD, OPay, or Naira Card · 30-day or 1-year pass (no forced auto-debit)';

  private getSecretKey(): string {
    return (process.env.PAYSTACK_SECRET_KEY || '').trim();
  }

  private getWebhookSecret(): string {
    return (process.env.PAYSTACK_WEBHOOK_SECRET || process.env.PAYSTACK_SECRET_KEY || '').trim();
  }

  private getOptionalPlanCode(interval: BillingInterval): string {
    const key = interval === 'annual' ? 'PAYSTACK_PLAN_ANNUAL' : 'PAYSTACK_PLAN_MONTHLY';
    return (process.env[key] || '').trim();
  }

  isConfigured(): boolean {
    return Boolean(this.getSecretKey());
  }

  supportsPortal(): boolean {
    return false;
  }

  async createCheckout(params: CreateCheckoutParams): Promise<CheckoutSessionResult> {
    const secretKey = this.getSecretKey();
    if (!secretKey) {
      throw new Error('Paystack is not configured on this server yet.');
    }

    const amountMajor = getPriceForInterval('NGN', params.interval);
    const amountKobo = Math.round(amountMajor * 100);
    const reference = `sekh_ng_${params.interval === 'annual' ? 'yr' : 'mo'}_${Date.now()}_${crypto
      .randomBytes(5)
      .toString('hex')}`;

    const planCode = this.getOptionalPlanCode(params.interval);
    const callbackUrl = new URL(params.successUrl);
    callbackUrl.searchParams.set('provider', this.id);
    callbackUrl.searchParams.set('reference', reference);

    const payload: Record<string, unknown> = {
      email: params.userEmail,
      amount: amountKobo,
      currency: 'NGN',
      reference,
      callback_url: callbackUrl.toString(),
      channels: planCode
        ? ['card', 'bank', 'bank_transfer', 'ussd', 'mobile_money']
        : ['bank_transfer', 'card', 'bank', 'ussd', 'mobile_money'],
      metadata: {
        userId: params.userId,
        plan: 'pro',
        interval: params.interval,
        currency: 'NGN',
        billingMode: planCode ? 'recurring' : 'pass',
        app: 'sekh',
      },
    };

    if (planCode) {
      payload.plan = planCode;
    }

    const response = await fetch(`${PAYSTACK_API_BASE}/transaction/initialize`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = (await response.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; reference?: string };
    };

    if (!response.ok || !data.status || !data.data?.authorization_url) {
      console.error('[PaystackBillingProvider] Initialize failed:', response.status, data);
      throw new Error('Could not initialize Paystack checkout right now. Please try again shortly.');
    }

    return {
      checkoutUrl: data.data.authorization_url,
      provider: this.id,
      reference: data.data.reference || reference,
    };
  }

  private normalizeChargeData(
    eventType: string,
    data: Record<string, any>
  ): NormalizedBillingEvent | null {
    if (String(data.status || '').toLowerCase() !== 'success') {
      return null;
    }

    const metadata = (data.metadata || {}) as Record<string, unknown>;
    const interval: BillingInterval =
      metadata.interval === 'annual' ||
      String(data.reference || '').startsWith('sekh_ng_yr_')
        ? 'annual'
        : 'monthly';

    // Validate paid amount matches or exceeds our server-side NGN catalog price (in kobo)
    const expectedKobo = Math.round(getPriceForInterval('NGN', interval) * 100);
    const paidAmount = Number(data.amount || 0);
    const currency = String(data.currency || 'NGN').toUpperCase();

    if (currency !== 'NGN' || paidAmount < expectedKobo) {
      console.warn(
        '[PaystackBillingProvider] Ignoring underpaid or non-NGN charge:',
        data.reference,
        currency,
        paidAmount,
        'expected >=',
        expectedKobo
      );
      return null;
    }

    const reference = typeof data.reference === 'string' ? data.reference : String(data.id || Date.now());
    const userId = typeof metadata.userId === 'string' ? metadata.userId : null;
    const customerEmail =
      (typeof data.customer?.email === 'string' && data.customer.email) || null;
    const customerCode =
      (typeof data.customer?.customer_code === 'string' && data.customer.customer_code) || null;
    const isRecurringPlan = Boolean(data.plan && typeof data.plan === 'string');

    return {
      eventId: `charge:${reference}`,
      eventType,
      provider: this.id,
      action: 'activate_or_renew',
      userId,
      customerEmail,
      plan: 'pro',
      status: 'active',
      billingMode: isRecurringPlan ? 'recurring' : 'pass',
      interval,
      currency: 'NGN',
      providerCustomerId: customerCode,
      providerSubscriptionId:
        typeof data.subscription_code === 'string' ? data.subscription_code : null,
      providerReference: reference,
      extendPassDays: getPassDurationDays(interval),
      cancelAtPeriodEnd: false,
      metadata: {
        ...metadata,
        channel: data.channel || null,
        paidAt: data.paid_at || null,
      },
      rawPayload: data,
    };
  }

  async verifyPayment(reference: string): Promise<NormalizedBillingEvent | null> {
    const secretKey = this.getSecretKey();
    if (!secretKey) {
      throw new Error('Paystack is not configured on this server.');
    }

    const cleanRef = reference.trim();
    if (!cleanRef || cleanRef.length > 160) {
      throw new Error('Invalid payment reference.');
    }

    const response = await fetch(
      `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(cleanRef)}`,
      {
        headers: {
          Authorization: `Bearer ${secretKey}`,
          Accept: 'application/json',
        },
      }
    );

    const payload = (await response.json().catch(() => ({}))) as {
      status?: boolean;
      data?: Record<string, any>;
    };

    if (!response.ok || !payload.status || !payload.data) {
      return null;
    }

    return this.normalizeChargeData('transaction.verify', payload.data);
  }

  async verifyAndParseWebhook(
    rawBody: Buffer,
    headers: RawHeaders
  ): Promise<NormalizedBillingEvent | null> {
    const secret = this.getWebhookSecret();
    if (!secret) {
      throw new Error('PAYSTACK_SECRET_KEY / PAYSTACK_WEBHOOK_SECRET is not configured.');
    }

    const signature =
      getHeader(headers, 'x-paystack-signature') || getHeader(headers, 'paystack-signature');
    if (!signature) {
      throw new Error('Missing x-paystack-signature header.');
    }

    const expectedHash = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
    if (!safeTimingEqualHex(expectedHash, signature)) {
      throw new Error('Invalid Paystack webhook signature.');
    }

    const event = JSON.parse(rawBody.toString('utf8')) as {
      event?: string;
      data?: Record<string, any>;
    };

    const eventType = event.event || '';
    const data = event.data || {};

    if (eventType === 'charge.success') {
      return this.normalizeChargeData(eventType, data);
    }

    if (eventType === 'subscription.disable' || eventType === 'subscription.not_renew') {
      const subCode = typeof data.subscription_code === 'string' ? data.subscription_code : null;
      return {
        eventId: `${eventType}:${subCode || data.id || Date.now()}`,
        eventType,
        provider: this.id,
        action: 'cancel_scheduled',
        customerEmail: typeof data.customer?.email === 'string' ? data.customer.email : null,
        plan: 'pro',
        status: 'canceled',
        billingMode: 'recurring',
        currency: 'NGN',
        providerCustomerId:
          typeof data.customer?.customer_code === 'string' ? data.customer.customer_code : null,
        providerSubscriptionId: subCode,
        cancelAtPeriodEnd: true,
        rawPayload: data,
      };
    }

    return null;
  }
}
