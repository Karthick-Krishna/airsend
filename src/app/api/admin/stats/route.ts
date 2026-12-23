import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { AuthError, requireAdminUser } from "@/lib/server/auth";
import { DEFAULT_SYSTEM_LIMITS, type SystemLimitsConfig } from "@/types/transfer";

const ACTIVE_STATUSES = new Set([
  "initializing",
  "waiting_for_receiver",
  "receiver_detected",
  "awaiting_approval",
  "connecting",
  "direct_connection_established",
  "turn_relay_established",
  "cloud_upload",
  "cloud_download",
  "transferring",
  "paused",
  "reconnecting",
  "verifying",
]);

export async function GET(req: NextRequest) {
  try {
    await requireAdminUser(req);
    const db = getAdminDb();

    const [usersSnap, transfersSnap, limitsSnap, rateLimitsSnap] = await Promise.all([
      db.collection("users").limit(500).get(),
      db.collection("transfers").orderBy("createdAt", "desc").limit(1000).get(),
      db.collection("systemConfig").doc("limits").get(),
      db.collection("rateLimits").limit(200).get(),
    ]);

    let totalStorageUsage = 0;
    const users = usersSnap.docs.map((doc) => {
      const d = doc.data();
      totalStorageUsage += Number(d.storageUsage || 0);
      return {
        uid: doc.id,
        displayName: String(d.displayName || "User"),
        accountStatus: String(d.accountStatus || "active"),
        role: String(d.role || "user"),
        storageUsage: Number(d.storageUsage || 0),
        transferCount: Number(d.transferCount || 0),
      };
    });

    let activeTransfers = 0;
    let completedTransfers = 0;
    let failedTransfers = 0;
    let expiredTransfers = 0;
    let totalFilesTransferred = 0;
    let totalDataTransferredBytes = 0;
    let turnRelayTransfers = 0;
    let cloudTransfers = 0;
    let speedSum = 0;
    let speedCount = 0;

    transfersSnap.docs.forEach((doc) => {
      const d = doc.data();
      const status = String(d.transferStatus || "");
      if (ACTIVE_STATUSES.has(status)) activeTransfers++;
      if (status === "completed") {
        completedTransfers++;
        totalFilesTransferred += Number(d.totalFiles || 0);
        totalDataTransferredBytes += Number(d.bytesTransferred || d.totalSize || 0);
        if (typeof d.averageSpeedBps === "number" && d.averageSpeedBps > 0) {
          speedSum += d.averageSpeedBps;
          speedCount++;
        }
      } else if (status === "failed") {
        failedTransfers++;
      } else if (status === "expired") {
        expiredTransfers++;
      }
      if (d.turnRelayUsed === true || String(d.connectionMode || "").startsWith("turn_")) {
        turnRelayTransfers++;
      }
      if (d.transferType === "cloud" || d.connectionMode === "cloud_storage") {
        cloudTransfers++;
      }
    });

    const finishedTotal = completedTransfers + failedTransfers;
    const transferSuccessRate =
      finishedTotal > 0 ? (completedTransfers / finishedTotal) * 100 : 100;

    const rateLimitAlerts = rateLimitsSnap.docs
      .filter((doc) => Number(doc.data().count || 0) >= 10)
      .map((doc) => ({
        scope: String(doc.data().scope || "unknown"),
        count: Number(doc.data().count || 0),
        windowStart: Number(doc.data().windowStart || 0),
      }));

    const limits: SystemLimitsConfig = limitsSnap.exists
      ? { ...DEFAULT_SYSTEM_LIMITS, ...(limitsSnap.data() as Partial<SystemLimitsConfig>) }
      : DEFAULT_SYSTEM_LIMITS;

    return NextResponse.json({
      metrics: {
        totalUsers: usersSnap.size,
        activeTransfers,
        completedTransfers,
        failedTransfers,
        expiredTransfers,
        totalFilesTransferred,
        totalDataTransferredBytes,
        cloudStorageUsageBytes: totalStorageUsage,
        turnRelayTransfers,
        cloudTransfers,
        averageTransferSpeedBps: speedCount > 0 ? speedSum / speedCount : 0,
        transferSuccessRate,
      },
      abuseAlerts: rateLimitAlerts,
      users,
      limits,
      systemHealth: {
        firestoreConnected: true,
        turnConfigured: Boolean(process.env.TURN_URLS && process.env.TURN_CREDENTIAL_SECRET),
        timestamp: Date.now(),
      },
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[admin/stats] error:", err);
    return NextResponse.json(
      { error: "Failed to load administrator statistics" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    await requireAdminUser(req);
    const db = getAdminDb();
    const body = (await req.json()) as {
      action: "update_limits" | "update_user_status";
      limits?: Partial<SystemLimitsConfig>;
      targetUid?: string;
      accountStatus?: "active" | "suspended";
    };

    if (body.action === "update_limits" && body.limits) {
      const merged: SystemLimitsConfig = {
        ...DEFAULT_SYSTEM_LIMITS,
        ...body.limits,
      };
      await db.collection("systemConfig").doc("limits").set(merged, { merge: true });
      await db.collection("systemConfig").doc("publicLimits").set({
        maxFileSizeBytesRegistered: merged.maxFileSizeBytesRegistered,
        maxFileSizeBytesGuest: merged.maxFileSizeBytesGuest,
        maxTransferSizeBytesRegistered: merged.maxTransferSizeBytesRegistered,
        maxTransferSizeBytesGuest: merged.maxTransferSizeBytesGuest,
        defaultExpiryMinutes: merged.defaultExpiryMinutes,
        maxExpiryMinutes: merged.maxExpiryMinutes,
        allowAnonymousGuests: merged.allowAnonymousGuests,
      });
      return NextResponse.json({ ok: true, limits: merged });
    }

    if (
      body.action === "update_user_status" &&
      body.targetUid &&
      (body.accountStatus === "active" || body.accountStatus === "suspended")
    ) {
      await db
        .collection("users")
        .doc(body.targetUid)
        .update({ accountStatus: body.accountStatus });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Invalid admin action" }, { status: 400 });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Failed to apply admin update" },
      { status: 500 }
    );
  }
}
