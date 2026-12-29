import crypto from 'node:crypto';
import { and, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.js';
import { aiUsageEvents, integrationConnections } from '../../db/schema.js';
import { isDatabaseConnectionError } from '../../middleware/userContext.js';
import type { PlanTier } from '../../contracts/index.js';
import {
  FREE_HOURLY_BURST_LIMIT,
  GUEST_AI_CAPTURE_LIMIT,
  GUEST_AI_WINDOW_DAYS,
  PRO_HOURLY_BURST_LIMIT,
  VOICE_PAIRING_WINDOW_MS,
  getCurrentMonthKey,
  getNextMonthResetIso,
  getNextUtcDayResetIso,
  getNextUtcWeekResetIso,
  getPlanLimits,
  getUtcDayStart,
  getUtcWeekStart,
} from './plans.js';

export type AiUsageKind = 'capture' | 'transcribe' | 'report';

export interface QuotaDenial {
  allowed: false;
  status: number;
  code:
    | 'GUEST_LIMIT_REACHED'
    | 'GUEST_REPORT_REQUIRES_AUTH'
    | 'UPGRADE_REQUIRED'
    | 'HOURLY_RATE_LIMIT';
  error: string;
  requiresAuth?: boolean;
  requiresUpgrade?: boolean;
  feature?: 'ai_captures' | 'ai_reports';
  used?: number;
  limit?: number;
  resetsAt?: string;
}

export interface QuotaApproval {
  allowed: true;
  tier: PlanTier | 'guest';
  /** Call ONLY after AI processing succeeds so transient failures never burn user credits. */
  commit: () => Promise<void>;
}

export type QuotaCheckResult = QuotaApproval | QuotaDenial;

// In-memory fallback strictly for local dev when DATABASE_URL is offline
interface MemoryUsageRecord {
  id: string;
  key: string;
  kind: AiUsageKind;
  monthKey: string;
  paired: boolean;
  createdAtMs: number;
}
const memoryUsageLog: MemoryUsageRecord[] = [];

export function hashGuestIp(rawIp: string | undefined): string {
  const normalized = (rawIp || 'unknown').trim().replace(/^::ffff:/, '');
  const salt =
    process.env.TOKEN_ENCRYPTION_KEY || process.env.AUTH_SECRET || 'sekh-guest-quota-salt';
  return crypto.createHmac('sha256', salt).update(`guest:${normalized}`).digest('hex');
}

export interface UserUsageWindowCounts {
  capturesToday: number;
  capturesThisWeek: number;
  reportsThisMonth: number;
}

export async function getUserUsageWindowCounts(
  userId: string,
  now = new Date()
): Promise<UserUsageWindowCounts> {
  const dayStart = getUtcDayStart(now);
  const weekStart = getUtcWeekStart(now);
  const monthKey = getCurrentMonthKey(now);

  try {
    const captureFilter = or(
      eq(aiUsageEvents.kind, 'capture'),
      and(eq(aiUsageEvents.kind, 'transcribe'), isNull(aiUsageEvents.voiceCreditGroup))
    );

    const [[todayRow], [weekRow], [reportRow]] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiUsageEvents)
        .where(
          and(
            eq(aiUsageEvents.userId, userId),
            gte(aiUsageEvents.createdAt, dayStart),
            captureFilter
          )
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiUsageEvents)
        .where(
          and(
            eq(aiUsageEvents.userId, userId),
            gte(aiUsageEvents.createdAt, weekStart),
            captureFilter
          )
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiUsageEvents)
        .where(
          and(
            eq(aiUsageEvents.userId, userId),
            eq(aiUsageEvents.monthKey, monthKey),
            eq(aiUsageEvents.kind, 'report')
          )
        ),
    ]);

    return {
      capturesToday: Number(todayRow?.count || 0),
      capturesThisWeek: Number(weekRow?.count || 0),
      reportsThisMonth: Number(reportRow?.count || 0),
    };
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    const key = `user:${userId}`;
    const dayStartMs = dayStart.getTime();
    const weekStartMs = weekStart.getTime();
    const userRecords = memoryUsageLog.filter((r) => r.key === key);
    const isCountedCapture = (r: MemoryUsageRecord) =>
      r.kind === 'capture' || (r.kind === 'transcribe' && !r.paired);

    return {
      capturesToday: userRecords.filter((r) => r.createdAtMs >= dayStartMs && isCountedCapture(r))
        .length,
      capturesThisWeek: userRecords.filter(
        (r) => r.createdAtMs >= weekStartMs && isCountedCapture(r)
      ).length,
      reportsThisMonth: userRecords.filter((r) => r.monthKey === monthKey && r.kind === 'report')
        .length,
    };
  }
}

export async function getGuestCaptureCount(guestHash: string): Promise<number> {
  const cutoff = new Date(Date.now() - GUEST_AI_WINDOW_DAYS * 86_400_000);
  try {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(aiUsageEvents)
      .where(
        and(
          eq(aiUsageEvents.guestHash, guestHash),
          gte(aiUsageEvents.createdAt, cutoff),
          or(
            eq(aiUsageEvents.kind, 'capture'),
            and(eq(aiUsageEvents.kind, 'transcribe'), isNull(aiUsageEvents.voiceCreditGroup))
          )
        )
      );
    return Number(row?.count || 0);
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    const key = `guest:${guestHash}`;
    const cutoffMs = cutoff.getTime();
    return memoryUsageLog.filter(
      (r) =>
        r.key === key &&
        r.createdAtMs >= cutoffMs &&
        (r.kind === 'capture' || (r.kind === 'transcribe' && !r.paired))
    ).length;
  }
}

async function findRecentUnpairedTranscribe(opts: {
  userId?: string | null;
  guestHash?: string | null;
}): Promise<string | null> {
  const cutoff = new Date(Date.now() - VOICE_PAIRING_WINDOW_MS);
  try {
    const ownerCondition = opts.userId
      ? eq(aiUsageEvents.userId, opts.userId)
      : eq(aiUsageEvents.guestHash, opts.guestHash || '');

    const rows = await db
      .select({ id: aiUsageEvents.id })
      .from(aiUsageEvents)
      .where(
        and(
          ownerCondition,
          eq(aiUsageEvents.kind, 'transcribe'),
          isNull(aiUsageEvents.voiceCreditGroup),
          gte(aiUsageEvents.createdAt, cutoff)
        )
      )
      .orderBy(desc(aiUsageEvents.createdAt))
      .limit(1);

    return rows[0]?.id || null;
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    const key = opts.userId ? `user:${opts.userId}` : `guest:${opts.guestHash}`;
    const cutoffMs = cutoff.getTime();
    const match = [...memoryUsageLog]
      .reverse()
      .find(
        (r) =>
          r.key === key &&
          r.kind === 'transcribe' &&
          !r.paired &&
          r.createdAtMs >= cutoffMs
      );
    return match?.id || null;
  }
}

async function getUserHourlyUsageCount(userId: string): Promise<number> {
  const cutoff = new Date(Date.now() - 60 * 60 * 1000);
  try {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(aiUsageEvents)
      .where(and(eq(aiUsageEvents.userId, userId), gte(aiUsageEvents.createdAt, cutoff)));
    return Number(row?.count || 0);
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    const key = `user:${userId}`;
    const cutoffMs = cutoff.getTime();
    return memoryUsageLog.filter((r) => r.key === key && r.createdAtMs >= cutoffMs).length;
  }
}

async function recordUsageEvent(opts: {
  userId?: string | null;
  guestHash?: string | null;
  kind: AiUsageKind;
  pairedTranscribeId?: string | null;
}): Promise<void> {
  const monthKey = getCurrentMonthKey();
  const groupId = opts.pairedTranscribeId ? `pair:${opts.pairedTranscribeId}` : null;

  try {
    if (opts.pairedTranscribeId) {
      await db
        .update(aiUsageEvents)
        .set({ voiceCreditGroup: groupId })
        .where(eq(aiUsageEvents.id, opts.pairedTranscribeId));
    }

    await db.insert(aiUsageEvents).values({
      userId: opts.userId || null,
      guestHash: opts.userId ? null : opts.guestHash || null,
      kind: opts.kind,
      monthKey,
      voiceCreditGroup: groupId,
    });
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    if (opts.pairedTranscribeId) {
      const existing = memoryUsageLog.find((r) => r.id === opts.pairedTranscribeId);
      if (existing) existing.paired = true;
    }
    memoryUsageLog.push({
      id: crypto.randomUUID(),
      key: opts.userId ? `user:${opts.userId}` : `guest:${opts.guestHash}`,
      kind: opts.kind,
      monthKey,
      paired: Boolean(opts.pairedTranscribeId),
      createdAtMs: Date.now(),
    });
  }
}

export async function checkAiQuota(params: {
  userId: string | null;
  tier: PlanTier;
  guestIp: string | undefined;
  kind: AiUsageKind;
}): Promise<QuotaCheckResult> {
  const { userId, tier, guestIp, kind } = params;
  const now = new Date();

  // 1. Guest flow (strictly capped below Free: 2 total AI tries, no AI reports)
  if (!userId) {
    if (kind === 'report') {
      return {
        allowed: false,
        status: 401,
        code: 'GUEST_REPORT_REQUIRES_AUTH',
        requiresAuth: true,
        error: 'Sign in free to generate AI reports (4 free reports/month + cloud sync).',
      };
    }

    const guestHash = hashGuestIp(guestIp);
    const pairedTranscribeId =
      kind === 'capture' ? await findRecentUnpairedTranscribe({ guestHash }) : null;

    if (!pairedTranscribeId) {
      const used = await getGuestCaptureCount(guestHash);
      if (used >= GUEST_AI_CAPTURE_LIMIT) {
        return {
          allowed: false,
          status: 429,
          code: 'GUEST_LIMIT_REACHED',
          requiresAuth: true,
          used,
          limit: GUEST_AI_CAPTURE_LIMIT,
          error: `You've used both free guest AI tries. Sign in free for 2 AI captures/day (5/week), 3-min voice notes, and cloud sync.`,
        };
      }
    }

    return {
      allowed: true,
      tier: 'guest',
      commit: () => recordUsageEvent({ guestHash, kind, pairedTranscribeId }),
    };
  }

  // 2. Signed-in user flow (Free vs Pro — Daily + Weekly captures, Monthly reports)
  const limits = getPlanLimits(tier);
  const hourlyLimit = tier === 'pro' ? PRO_HOURLY_BURST_LIMIT : FREE_HOURLY_BURST_LIMIT;
  const hourlyUsed = await getUserHourlyUsageCount(userId);
  if (hourlyUsed >= hourlyLimit) {
    return {
      allowed: false,
      status: 429,
      code: 'HOURLY_RATE_LIMIT',
      error: `You've reached the hourly AI burst limit (${hourlyLimit}/hour). Please try again shortly.`,
    };
  }

  const { capturesToday, capturesThisWeek, reportsThisMonth } = await getUserUsageWindowCounts(
    userId,
    now
  );

  if (kind === 'report') {
    if (reportsThisMonth >= limits.maxAiReportsPerMonth) {
      const resetsAt = getNextMonthResetIso(now);
      const msg =
        tier === 'free'
          ? `You've used all ${limits.maxAiReportsPerMonth} free AI reports this month. Upgrade to Pro for 50 reports/month and unlimited date windows.`
          : `You've reached this month's fair-use limit (${limits.maxAiReportsPerMonth} AI reports). Your quota resets on the 1st of next month.`;
      return {
        allowed: false,
        status: tier === 'free' ? 402 : 429,
        code: tier === 'free' ? 'UPGRADE_REQUIRED' : 'HOURLY_RATE_LIMIT',
        requiresUpgrade: tier === 'free',
        feature: 'ai_reports',
        used: reportsThisMonth,
        limit: limits.maxAiReportsPerMonth,
        resetsAt,
        error: msg,
      };
    }

    return {
      allowed: true,
      tier,
      commit: () => recordUsageEvent({ userId, kind: 'report' }),
    };
  }

  // Capture or Transcribe (voice transcription + subsequent compile within 15 min = 1 credit)
  const pairedTranscribeId =
    kind === 'capture' ? await findRecentUnpairedTranscribe({ userId }) : null;

  if (!pairedTranscribeId) {
    if (capturesToday >= limits.maxAiCapturesPerDay) {
      const resetsAt = getNextUtcDayResetIso(now);
      const msg =
        tier === 'free'
          ? `You've used today's ${limits.maxAiCapturesPerDay} free AI captures (resets tomorrow). Upgrade to Pro for 15/day and 5-min voice notes, or keep saving raw notes unlimited.`
          : `You've reached today's fair-use limit (${limits.maxAiCapturesPerDay} AI captures). Your daily limit resets tomorrow.`;
      return {
        allowed: false,
        status: tier === 'free' ? 402 : 429,
        code: tier === 'free' ? 'UPGRADE_REQUIRED' : 'HOURLY_RATE_LIMIT',
        requiresUpgrade: tier === 'free',
        feature: 'ai_captures',
        used: capturesToday,
        limit: limits.maxAiCapturesPerDay,
        resetsAt,
        error: msg,
      };
    }

    if (capturesThisWeek >= limits.maxAiCapturesPerWeek) {
      const resetsAt = getNextUtcWeekResetIso(now);
      const msg =
        tier === 'free'
          ? `You've used all ${limits.maxAiCapturesPerWeek} free AI captures this week (resets Monday). Upgrade to Pro for 15/day (75/week) and 5-min voice notes, or save raw notes unlimited.`
          : `You've reached this week's fair-use limit (${limits.maxAiCapturesPerWeek} AI captures). Your weekly limit resets Monday.`;
      return {
        allowed: false,
        status: tier === 'free' ? 402 : 429,
        code: tier === 'free' ? 'UPGRADE_REQUIRED' : 'HOURLY_RATE_LIMIT',
        requiresUpgrade: tier === 'free',
        feature: 'ai_captures',
        used: capturesThisWeek,
        limit: limits.maxAiCapturesPerWeek,
        resetsAt,
        error: msg,
      };
    }
  }

  return {
    allowed: true,
    tier,
    commit: () => recordUsageEvent({ userId, kind, pairedTranscribeId }),
  };
}

export async function getUserActiveIntegrationProviders(userId: string): Promise<string[]> {
  try {
    const rows = await db
      .select({ provider: integrationConnections.provider })
      .from(integrationConnections)
      .where(eq(integrationConnections.userId, userId));
    return rows.map((r) => r.provider);
  } catch (err) {
    if (isDatabaseConnectionError(err)) return [];
    throw err;
  }
}
