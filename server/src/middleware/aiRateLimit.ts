import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { optionalSessionUserId } from './userContext.js';
import {
  checkAiQuota,
  getUserEntitlement,
  type AiUsageKind,
} from '../services/billing/index.js';
import type { PlanTier } from '../contracts/index.js';

export type AiRateLimitKind = AiUsageKind;

export interface RequestWithAiQuota extends Request {
  authUserId?: string | null;
  userPlanTier?: PlanTier;
  commitAiUsage?: () => Promise<void>;
}

/**
 * Persistent Postgres-backed AI quota middleware (replaces volatile in-memory counters).
 * - Guest: 3 AI captures per 30 days per IP (no AI reports)
 * - Free: 15 AI captures/month (voice transcribe + compile within 15 min = 1 credit), 2 AI reports/month
 * - Pro: 300 AI captures/month, 50 AI reports/month
 *
 * Attaches `req.commitAiUsage()` so route handlers only burn a credit AFTER Gemini succeeds.
 */
export function createAiRateLimit(kind: AiRateLimitKind): RequestHandler[] {
  const enforce: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = await optionalSessionUserId(req);
      const entitlement = await getUserEntitlement(userId);
      const quota = await checkAiQuota({
        userId,
        tier: entitlement.tier,
        guestIp: req.ip,
        kind,
      });

      if (!quota.allowed) {
        return res.status(quota.status).json({
          error: quota.error,
          code: quota.code,
          requiresAuth: Boolean(quota.requiresAuth),
          requiresUpgrade: Boolean(quota.requiresUpgrade),
          feature: quota.feature,
          used: quota.used,
          limit: quota.limit,
          resetsAt: quota.resetsAt,
        });
      }

      const typedReq = req as RequestWithAiQuota;
      typedReq.authUserId = userId;
      typedReq.userPlanTier = entitlement.tier;
      typedReq.commitAiUsage = quota.commit;
      return next();
    } catch (err) {
      console.error(`[createAiRateLimit:${kind}] Quota check failed:`, err);
      return res.status(503).json({
        error: 'Unable to verify AI usage quota right now. Please try again shortly.',
      });
    }
  };

  return [enforce];
}
