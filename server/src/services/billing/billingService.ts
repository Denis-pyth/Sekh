import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { billingEvents, subscriptions, users, type SubscriptionRow } from '../../db/schema.js';
import { isDatabaseConnectionError } from '../../middleware/userContext.js';
import type {
  BillingCurrency,
  BillingInterval,
  BillingMode,
  BillingStatusResponse,
  PlanTier,
  SubscriptionStatus,
  SubscriptionSummary,
} from '../../contracts/index.js';
import type { NormalizedBillingEvent } from './types.js';
import {
  GUEST_AI_CAPTURE_LIMIT,
  GUEST_AI_WINDOW_DAYS,
  GUEST_VOICE_MAX_SECONDS,
  getCurrentMonthKey,
  getNextMonthResetIso,
  getNextUtcDayResetIso,
  getNextUtcWeekResetIso,
  getPlanLimits,
  isSupportedCurrency,
} from './plans.js';
import { buildBillingCatalog, getBillingProvider } from './registry.js';
import {
  getGuestCaptureCount,
  getUserActiveIntegrationProviders,
  getUserUsageWindowCounts,
  hashGuestIp,
} from './usageService.js';

const ACTIVE_PRO_STATUSES = new Set<string>(['active', 'trialing', 'past_due', 'canceled']);

export interface ResolvedEntitlement {
  tier: PlanTier;
  isPro: boolean;
  subscription: SubscriptionRow | null;
}

export async function getUserSubscriptionRow(userId: string): Promise<SubscriptionRow | null> {
  try {
    const rows = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId))
      .limit(1);
    return rows[0] || null;
  } catch (err) {
    if (isDatabaseConnectionError(err)) return null;
    throw err;
  }
}

export async function getUserEntitlement(userId: string | null): Promise<ResolvedEntitlement> {
  if (!userId) {
    return { tier: 'free', isPro: false, subscription: null };
  }

  const sub = await getUserSubscriptionRow(userId);
  if (!sub || sub.plan !== 'pro') {
    return { tier: 'free', isPro: false, subscription: sub };
  }

  const now = Date.now();
  const periodEndMs = sub.currentPeriodEnd ? sub.currentPeriodEnd.getTime() : null;
  const isPeriodValid = periodEndMs === null || periodEndMs > now;
  const isStatusValid = ACTIVE_PRO_STATUSES.has(sub.status);

  if (isPeriodValid && isStatusValid) {
    return { tier: 'pro', isPro: true, subscription: sub };
  }

  // Subscription period elapsed — downgrade lazily in DB so status stays accurate
  if (periodEndMs !== null && periodEndMs <= now && sub.status !== 'expired') {
    db.update(subscriptions)
      .set({ plan: 'free', status: 'expired', cancelAtPeriodEnd: false, updatedAt: new Date() })
      .where(eq(subscriptions.id, sub.id))
      .catch(() => {});
  }

  return { tier: 'free', isPro: false, subscription: sub };
}

export async function canUserConnectIntegration(
  userId: string,
  providerKey: string
): Promise<{ allowed: boolean; tier: PlanTier; activeCount: number; maxAllowed: number }> {
  const entitlement = await getUserEntitlement(userId);
  const limits = getPlanLimits(entitlement.tier);
  const connected = await getUserActiveIntegrationProviders(userId);

  // Reconnecting an already-connected provider is always allowed
  if (connected.includes(providerKey)) {
    return {
      allowed: true,
      tier: entitlement.tier,
      activeCount: connected.length,
      maxAllowed: limits.maxActiveIntegrations,
    };
  }

  return {
    allowed: connected.length < limits.maxActiveIntegrations,
    tier: entitlement.tier,
    activeCount: connected.length,
    maxAllowed: limits.maxActiveIntegrations,
  };
}

async function resolveEventUserId(event: NormalizedBillingEvent): Promise<string | null> {
  if (event.userId) {
    const existingUser = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, event.userId))
      .limit(1);
    if (existingUser[0]?.id) return existingUser[0].id;
  }

  if (event.providerSubscriptionId) {
    const bySub = await db
      .select({ userId: subscriptions.userId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.provider, event.provider),
          eq(subscriptions.providerSubscriptionId, event.providerSubscriptionId)
        )
      )
      .limit(1);
    if (bySub[0]?.userId) return bySub[0].userId;
  }

  if (event.providerCustomerId) {
    const byCust = await db
      .select({ userId: subscriptions.userId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.provider, event.provider),
          eq(subscriptions.providerCustomerId, event.providerCustomerId)
        )
      )
      .limit(1);
    if (byCust[0]?.userId) return byCust[0].userId;
  }

  if (event.customerEmail) {
    const byEmail = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, event.customerEmail.trim().toLowerCase()))
      .limit(1);
    if (byEmail[0]?.id) return byEmail[0].id;
  }

  return null;
}

/**
 * Idempotently applies a normalized billing event from ANY registered payment provider.
 * Deduplicated via `billing_events (provider, provider_event_id)` so webhooks and
 * return-URL verification callbacks can never double-extend a user's pass.
 */
export async function applyBillingEvent(
  event: NormalizedBillingEvent,
  options?: { fallbackUserId?: string | null }
): Promise<{ applied: boolean; duplicate: boolean; userId: string | null; tier: PlanTier }> {
  if (event.action === 'ignore') {
    return { applied: false, duplicate: false, userId: null, tier: 'free' };
  }

  const userId = (await resolveEventUserId(event)) || options?.fallbackUserId || null;
  if (!userId) {
    console.warn(
      `[BillingService] Could not map ${event.provider} event ${event.eventType} (${event.eventId}) to a SEKH user.`
    );
    return { applied: false, duplicate: false, userId: null, tier: 'free' };
  }

  // Idempotency lock: insert into billing_events first
  const inserted = await db
    .insert(billingEvents)
    .values({
      provider: event.provider,
      providerEventId: event.eventId,
      eventType: event.eventType,
      userId,
      payload: event.rawPayload || {},
    })
    .onConflictDoNothing({
      target: [billingEvents.provider, billingEvents.providerEventId],
    })
    .returning({ id: billingEvents.id });

  if (inserted.length === 0) {
    const current = await getUserEntitlement(userId);
    return { applied: false, duplicate: true, userId, tier: current.tier };
  }

  const existing = await getUserSubscriptionRow(userId);
  const now = new Date();

  let nextPeriodStart = event.currentPeriodStart ?? existing?.currentPeriodStart ?? now;
  let nextPeriodEnd = event.currentPeriodEnd ?? existing?.currentPeriodEnd ?? null;

  // Fixed-term pass stacking (e.g. Paystack NGN Bank Transfer 30-day or 365-day pass)
  if (event.action === 'activate_or_renew' && event.extendPassDays && !event.currentPeriodEnd) {
    const existingEnd =
      existing &&
      existing.plan === 'pro' &&
      existing.currentPeriodEnd &&
      existing.currentPeriodEnd.getTime() > now.getTime()
        ? existing.currentPeriodEnd
        : now;
    nextPeriodStart = existing && existing.plan === 'pro' && existing.currentPeriodStart ? existing.currentPeriodStart : now;
    nextPeriodEnd = new Date(existingEnd.getTime() + event.extendPassDays * 86_400_000);
  }

  const nextPlan: PlanTier = event.action === 'revoke' ? 'free' : event.plan;
  const nextStatus: SubscriptionStatus = event.status;
  const nextInterval: BillingInterval =
    event.interval || (existing?.interval === 'annual' ? 'annual' : 'monthly');
  const nextCurrency: BillingCurrency =
    event.currency && isSupportedCurrency(event.currency)
      ? event.currency
      : isSupportedCurrency(existing?.currency)
      ? existing.currency
      : 'USD';
  const nextBillingMode: BillingMode =
    event.billingMode || (existing?.billingMode === 'pass' ? 'pass' : 'recurring');

  const mergedMetadata: Record<string, unknown> = {
    ...(existing?.metadata || {}),
    ...(event.metadata || {}),
    lastEventType: event.eventType,
    lastEventAt: now.toISOString(),
  };

  if (existing) {
    await db
      .update(subscriptions)
      .set({
        plan: nextPlan,
        status: nextStatus,
        provider: event.provider,
        billingMode: nextBillingMode,
        interval: nextInterval,
        currency: nextCurrency,
        providerCustomerId: event.providerCustomerId ?? existing.providerCustomerId,
        providerSubscriptionId: event.providerSubscriptionId ?? existing.providerSubscriptionId,
        providerReference: event.providerReference ?? existing.providerReference,
        currentPeriodStart: nextPeriodStart,
        currentPeriodEnd: nextPeriodEnd,
        cancelAtPeriodEnd:
          typeof event.cancelAtPeriodEnd === 'boolean'
            ? event.cancelAtPeriodEnd
            : existing.cancelAtPeriodEnd,
        metadata: mergedMetadata,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, existing.id));
  } else {
    await db.insert(subscriptions).values({
      userId,
      plan: nextPlan,
      status: nextStatus,
      provider: event.provider,
      billingMode: nextBillingMode,
      interval: nextInterval,
      currency: nextCurrency,
      providerCustomerId: event.providerCustomerId || null,
      providerSubscriptionId: event.providerSubscriptionId || null,
      providerReference: event.providerReference || null,
      currentPeriodStart: nextPeriodStart,
      currentPeriodEnd: nextPeriodEnd,
      cancelAtPeriodEnd: Boolean(event.cancelAtPeriodEnd),
      metadata: mergedMetadata,
    });
  }

  return { applied: true, duplicate: false, userId, tier: nextPlan };
}

export async function buildBillingStatusResponse(opts: {
  userId: string | null;
  guestIp: string | undefined;
}): Promise<BillingStatusResponse> {
  const { userId, guestIp } = opts;
  const now = new Date();
  const catalog = buildBillingCatalog();
  const checkoutEnabled = catalog.some((c) => c.checkoutAvailable);
  const monthKey = getCurrentMonthKey(now);
  const dailyResetsAt = getNextUtcDayResetIso(now);
  const weeklyResetsAt = getNextUtcWeekResetIso(now);
  const monthlyResetsAt = getNextMonthResetIso(now);

  if (!userId) {
    const guestHash = hashGuestIp(guestIp);
    const guestCaptures = await getGuestCaptureCount(guestHash);
    const freeLimits = getPlanLimits('free');

    return {
      tier: 'free',
      isPro: false,
      isAuthenticated: false,
      subscription: null,
      usage: {
        monthKey,
        aiCapturesUsedToday: guestCaptures,
        aiCapturesDailyLimit: GUEST_AI_CAPTURE_LIMIT,
        aiCapturesUsedThisWeek: guestCaptures,
        aiCapturesWeeklyLimit: GUEST_AI_CAPTURE_LIMIT,
        aiReportsUsed: 0,
        aiReportsLimit: 0,
        activeIntegrationsCount: 0,
        maxActiveIntegrations: 0,
        maxVoiceSeconds: GUEST_VOICE_MAX_SECONDS,
        dailyResetsAt,
        weeklyResetsAt,
        monthlyResetsAt,
        isGuest: true,
        guestWindowDays: GUEST_AI_WINDOW_DAYS,
      },
      limits: freeLimits,
      catalog,
      defaultCurrency: 'USD',
      checkoutEnabled,
    };
  }

  const entitlement = await getUserEntitlement(userId);
  const limits = getPlanLimits(entitlement.tier);
  const [{ capturesToday, capturesThisWeek, reportsThisMonth }, activeProviders] =
    await Promise.all([
      getUserUsageWindowCounts(userId, now),
      getUserActiveIntegrationProviders(userId),
    ]);

  let subscriptionSummary: SubscriptionSummary | null = null;
  if (entitlement.subscription && (entitlement.isPro || entitlement.subscription.provider !== 'manual')) {
    const sub = entitlement.subscription;
    const providerAdapter = getBillingProvider(sub.provider);
    const currency: BillingCurrency = isSupportedCurrency(sub.currency) ? sub.currency : 'USD';

    subscriptionSummary = {
      status: sub.status as SubscriptionStatus,
      provider: sub.provider,
      interval: sub.interval === 'annual' ? 'annual' : 'monthly',
      currency,
      billingMode: sub.billingMode === 'pass' ? 'pass' : 'recurring',
      currentPeriodStart: sub.currentPeriodStart ? sub.currentPeriodStart.toISOString() : null,
      currentPeriodEnd: sub.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null,
      cancelAtPeriodEnd: Boolean(sub.cancelAtPeriodEnd),
      canManagePortal: Boolean(
        entitlement.isPro &&
          sub.billingMode === 'recurring' &&
          providerAdapter?.supportsPortal() &&
          typeof providerAdapter.createPortalSession === 'function'
      ),
    };
  }

  return {
    tier: entitlement.tier,
    isPro: entitlement.isPro,
    isAuthenticated: true,
    subscription: subscriptionSummary,
    usage: {
      monthKey,
      aiCapturesUsedToday: capturesToday,
      aiCapturesDailyLimit: limits.maxAiCapturesPerDay,
      aiCapturesUsedThisWeek: capturesThisWeek,
      aiCapturesWeeklyLimit: limits.maxAiCapturesPerWeek,
      aiReportsUsed: reportsThisMonth,
      aiReportsLimit: limits.maxAiReportsPerMonth,
      activeIntegrationsCount: activeProviders.length,
      maxActiveIntegrations: limits.maxActiveIntegrations,
      maxVoiceSeconds: limits.maxVoiceSeconds,
      dailyResetsAt,
      weeklyResetsAt,
      monthlyResetsAt,
      isGuest: false,
    },
    limits,
    catalog,
    defaultCurrency: 'USD',
    checkoutEnabled,
  };
}
