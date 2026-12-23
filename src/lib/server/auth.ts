import { NextRequest } from "next/server";
import type { DecodedIdToken } from "firebase-admin/auth";
import { getAdminAuth, getAdminDb } from "@/lib/firebase/admin";

export interface AuthenticatedRequestUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string;
  isAnonymous: boolean;
  isAdmin: boolean;
  token: DecodedIdToken;
}

function getConfiguredAdminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0]!.trim();
  }
  return req.headers.get("x-real-ip") || "unknown";
}

export async function verifyRequestUser(
  req: NextRequest
): Promise<AuthenticatedRequestUser> {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    throw new AuthError("Missing Authorization Bearer token", 401);
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    throw new AuthError("Empty ID token", 401);
  }

  const adminAuth = getAdminAuth();
  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(idToken, true);
  } catch {
    throw new AuthError("Invalid or expired authentication token", 401);
  }

  const adminEmails = getConfiguredAdminEmails();
  const emailLower = decoded.email?.toLowerCase() || null;
  const emailVerified = Boolean(decoded.email_verified);
  let isAdmin =
    decoded.admin === true ||
    Boolean(emailLower && emailVerified && adminEmails.has(emailLower));

  // Sync admin custom claim if user matches verified ADMIN_EMAILS allowlist
  if (isAdmin && decoded.admin !== true) {
    try {
      await adminAuth.setCustomUserClaims(decoded.uid, {
        ...(decoded.claims || {}),
        admin: true,
      });
      await getAdminDb()
        .collection("users")
        .doc(decoded.uid)
        .set({ role: "admin" }, { merge: true });
    } catch {
      // Non-fatal if claim sync races
    }
  }

  // Enforce account suspension
  const userSnap = await getAdminDb().collection("users").doc(decoded.uid).get();
  if (userSnap.exists) {
    const data = userSnap.data()!;
    if (data.accountStatus === "suspended" || data.accountStatus === "disabled") {
      throw new AuthError("Account has been suspended by an administrator", 403);
    }
    if (data.role === "admin" && emailVerified) {
      isAdmin = true;
    }
  }

  const signInProvider = decoded.firebase?.sign_in_provider;
  const isAnonymous = signInProvider === "anonymous";

  return {
    uid: decoded.uid,
    email: decoded.email || null,
    emailVerified,
    displayName:
      (decoded.name as string | undefined) ||
      (userSnap.data()?.displayName as string | undefined) ||
      (isAnonymous ? "Guest Device" : decoded.email?.split("@")[0] || "AirSend User"),
    isAnonymous,
    isAdmin,
    token: decoded,
  };
}

export async function requireAdminUser(
  req: NextRequest
): Promise<AuthenticatedRequestUser> {
  const user = await verifyRequestUser(req);
  if (!user.isAdmin) {
    throw new AuthError("Administrator privileges required", 403);
  }
  return user;
}

export class AuthError extends Error {
  readonly status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}
