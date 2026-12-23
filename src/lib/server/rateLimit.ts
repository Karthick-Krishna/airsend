import { createHash } from "crypto";
import { getAdminDb } from "@/lib/firebase/admin";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Atomic Firestore-backed sliding-window rate limiter for Vercel serverless & Firebase functions.
 */
export async function checkRateLimit(params: {
  scope: string;
  identifier: string;
  limit: number;
  windowSeconds: number;
}): Promise<RateLimitResult> {
  const db = getAdminDb();
  const docId = hashKey(`${params.scope}:${params.identifier}`);
  const ref = db.collection("rateLimits").doc(docId);
  const now = Date.now();
  const windowMs = params.windowSeconds * 1000;

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data()! : null;

    if (!data || now - Number(data.windowStart || 0) >= windowMs) {
      tx.set(ref, {
        scope: params.scope,
        count: 1,
        windowStart: now,
        expiresAt: now + windowMs,
      });
      return {
        allowed: true,
        remaining: Math.max(0, params.limit - 1),
        retryAfterSeconds: 0,
      };
    }

    const currentCount = Number(data.count || 0);
    if (currentCount >= params.limit) {
      const retryAfterMs = Math.max(
        1000,
        Number(data.windowStart) + windowMs - now
      );
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    tx.update(ref, {
      count: currentCount + 1,
    });

    return {
      allowed: true,
      remaining: Math.max(0, params.limit - (currentCount + 1)),
      retryAfterSeconds: 0,
    };
  });
}
