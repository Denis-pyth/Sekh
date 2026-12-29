import { Router, raw, type Request } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import {
  DatabaseUnavailableError,
  UnauthorizedSessionError,
  isDatabaseConnectionError,
  optionalSessionUserId,
  resolveActiveUserId,
} from '../middleware/userContext.js';
import { getClientOrigin } from '../utils/oauthState.js';
import {
  SUPPORTED_CURRENCIES,
  applyBillingEvent,
  buildBillingStatusResponse,
  getBillingProvider,
  getUserSubscriptionRow,
  listBillingProviders,
  resolveProviderForCurrency,
} from '../services/billing/index.js';
import type { BillingCurrency } from '../contracts/index.js';

const checkoutSchema = z.object({
  interval: z.enum(['monthly', 'annual']),
  currency: z.enum(['USD', 'GBP', 'EUR', 'NGN']),
  provider: z.string().trim().min(1).max(64).optional(),
});

const verifySchema = z.object({
  provider: z.string().trim().min(1).max(64),
  reference: z.string().trim().min(3).max(200),
});

function handleBillingError(res: any, err: unknown, label: string) {
  if (err instanceof UnauthorizedSessionError) {
    return res.status(401).json({
      error: 'Please sign in first to manage billing or upgrade to Pro.',
      code: 'UNAUTHORIZED',
      requiresAuth: true,
    });
  }
  if (err instanceof DatabaseUnavailableError || isDatabaseConnectionError(err)) {
    return res.status(503).json({
      error: 'Billing is temporarily unavailable while the database reconnects. Please try again shortly.',
      offline: true,
    });
  }
  const message = err instanceof Error ? err.message : 'Unexpected billing error';
  console.error(`[${label}] Error:`, message);
  return res.status(500).json({ error: message });
}

/**
 * Raw-body webhook router — MUST be mounted BEFORE `express.json()` so provider
 * HMAC signatures are computed against the exact unmodified payload bytes.
 *
 * Route: POST /api/billing/webhooks/:provider
 * Any registered provider (active or legacy) stays routable forever.
 */
export const billingWebhookRouter = Router();

billingWebhookRouter.post(
  '/:provider',
  raw({ type: '*/*', limit: '2mb' }),
  async (req: Request, res) => {
    const providerId = String(req.params.provider || '').toLowerCase();
    const provider = getBillingProvider(providerId);

    if (!provider) {
      return res.status(404).json({ error: `Unknown billing provider "${providerId}".` });
    }

    const rawBody = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || ''), 'utf8');

    try {
      const normalized = await provider.verifyAndParseWebhook(rawBody, req.headers);
      if (!normalized) {
        return res.status(200).json({ received: true, ignored: true });
      }

      const result = await applyBillingEvent(normalized);
      return res.status(200).json({
        received: true,
        applied: result.applied,
        duplicate: result.duplicate,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Webhook verification failed';
      console.error(`[POST /api/billing/webhooks/${providerId}] Rejected:`, message);
      if (
        message.toLowerCase().includes('signature') ||
        message.toLowerCase().includes('header') ||
        message.toLowerCase().includes('timestamp')
      ) {
        return res.status(403).json({ error: 'Invalid webhook signature.' });
      }
      return res.status(500).json({ error: 'Webhook processing error.' });
    }
  }
);

/**
 * Standard JSON billing routes — mounted at /api/billing after `express.json()`.
 */
export const billingRouter = Router();

// GET /api/billing/status — works for Guests and Signed-in users
billingRouter.get('/status', async (req, res) => {
  try {
    const userId = await optionalSessionUserId(req);
    const status = await buildBillingStatusResponse({
      userId,
      guestIp: req.ip,
    });
    return res.json(status);
  } catch (err) {
    return handleBillingError(res, err, 'GET /api/billing/status');
  }
});

// GET /api/billing/providers — diagnostic/read-only view of registered gateways (zero secrets)
billingRouter.get('/providers', (_req, res) => {
  const providers = listBillingProviders().map((p) => ({
    id: p.id,
    displayName: p.displayName,
    supportedCurrencies: p.supportedCurrencies,
    billingMode: p.billingMode,
    configured: p.isConfigured(),
    supportsPortal: p.supportsPortal(),
  }));

  const routing: Record<BillingCurrency, string> = {
    USD: resolveProviderForCurrency('USD').id,
    GBP: resolveProviderForCurrency('GBP').id,
    EUR: resolveProviderForCurrency('EUR').id,
    NGN: resolveProviderForCurrency('NGN').id,
  };

  return res.json({
    supportedCurrencies: SUPPORTED_CURRENCIES,
    routing,
    providers,
  });
});

// POST /api/billing/checkout — starts a hosted checkout session via the resolved BillingProvider
billingRouter.post('/checkout', async (req, res) => {
  try {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Please select a valid billing interval and currency.',
      });
    }

    const userId = await resolveActiveUserId(req, { requireSessionInProd: true });
    const [userRow] = await db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!userRow?.email) {
      return res.status(400).json({
        error: 'Your account needs an email address before starting checkout.',
      });
    }

    const { interval, currency, provider: requestedProviderId } = parsed.data;
    const provider = requestedProviderId
      ? getBillingProvider(requestedProviderId)
      : resolveProviderForCurrency(currency);

    if (!provider) {
      return res.status(400).json({
        error: 'Selected payment gateway is not available on this server.',
      });
    }

    if (!provider.isConfigured()) {
      return res.status(503).json({
        code: 'CHECKOUT_NOT_CONFIGURED',
        error: `${provider.displayName} checkout is currently being finalized for ${currency}. Please try another currency or check back shortly.`,
      });
    }

    const clientOrigin = getClientOrigin();
    const successUrl =
      provider.id === 'paystack'
        ? `${clientOrigin}/settings?billing=verify`
        : `${clientOrigin}/settings?billing=success&provider=${encodeURIComponent(provider.id)}`;
    const cancelUrl = `${clientOrigin}/settings?billing=cancelled`;

    const session = await provider.createCheckout({
      userId: userRow.id,
      userEmail: userRow.email,
      userName: userRow.name,
      interval,
      currency,
      successUrl,
      cancelUrl,
    });

    return res.json(session);
  } catch (err) {
    return handleBillingError(res, err, 'POST /api/billing/checkout');
  }
});

// POST /api/billing/verify — server-side transaction verification (used on Paystack redirect return)
billingRouter.post('/verify', async (req, res) => {
  try {
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Provider and payment reference are required.' });
    }

    const userId = await resolveActiveUserId(req, { requireSessionInProd: true });
    const provider = getBillingProvider(parsed.data.provider);
    if (!provider || typeof provider.verifyPayment !== 'function') {
      return res.status(400).json({
        error: 'This payment provider confirms upgrades automatically via webhook.',
      });
    }

    if (!provider.isConfigured()) {
      return res.status(503).json({
        error: `${provider.displayName} verification is not configured on this server.`,
      });
    }

    const event = await provider.verifyPayment(parsed.data.reference);
    if (!event) {
      return res.status(200).json({
        verified: false,
        tier: 'free',
        message: 'Payment is still processing. Your Pro plan will activate automatically once confirmed.',
      });
    }

    // Security check: if metadata bound the checkout to a specific userId, prevent another user claiming it
    if (event.userId && event.userId !== userId) {
      return res.status(403).json({
        error: 'This payment reference belongs to a different account.',
      });
    }

    const result = await applyBillingEvent(event, { fallbackUserId: userId });
    return res.json({
      verified: true,
      tier: result.tier,
      message: result.duplicate
        ? 'Your SEKH Pro access is already active.'
        : 'Payment confirmed — welcome to SEKH Pro.',
    });
  } catch (err) {
    return handleBillingError(res, err, 'POST /api/billing/verify');
  }
});

// POST /api/billing/portal — opens the user's OWN subscription provider portal (backward compatible!)
billingRouter.post('/portal', async (req, res) => {
  try {
    const userId = await resolveActiveUserId(req, { requireSessionInProd: true });
    const sub = await getUserSubscriptionRow(userId);

    if (!sub || sub.plan !== 'pro') {
      return res.status(404).json({
        error: 'No active Pro subscription found for your account.',
      });
    }

    const provider = getBillingProvider(sub.provider);
    if (!provider || !provider.supportsPortal() || typeof provider.createPortalSession !== 'function') {
      return res.status(400).json({
        code: 'PORTAL_UNSUPPORTED',
        error:
          sub.billingMode === 'pass'
            ? 'Your Pro pass does not auto-renew — simply renew anytime before it expires.'
            : 'Self-serve billing portal is unavailable for this subscription. Email usesekh.app@gmail.com for help.',
      });
    }

    const [userRow] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const portal = await provider.createPortalSession({
      userId,
      userEmail: userRow?.email,
      providerCustomerId: sub.providerCustomerId,
      providerSubscriptionId: sub.providerSubscriptionId,
      returnUrl: `${getClientOrigin()}/settings`,
    });

    return res.json(portal);
  } catch (err) {
    return handleBillingError(res, err, 'POST /api/billing/portal');
  }
});
