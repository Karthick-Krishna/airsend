import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase/admin";
import { AuthError, verifyRequestUser } from "@/lib/server/auth";
import { DEFAULT_SYSTEM_LIMITS, type SystemLimitsConfig } from "@/types/transfer";

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequestUser(req);
    const body = (await req.json()) as { transferId?: string; totalBytes?: number };
    const transferId = String(body.transferId || "");
    const totalBytes = Number(body.totalBytes || 0);

    if (!transferId || !Number.isFinite(totalBytes) || totalBytes < 0) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    const db = getAdminDb();
    const txRef = db.collection("transfers").doc(transferId);
    const txSnap = await txRef.get();

    if (!txSnap.exists) {
      return NextResponse.json({ error: "Transfer not found" }, { status: 404 });
    }
    const txData = txSnap.data()!;
    if (txData.ownerUid !== user.uid) {
      return NextResponse.json({ error: "Only transfer owner can upload" }, { status: 403 });
    }

    const expiresAtMs =
      txData.expiresAt && typeof txData.expiresAt.toMillis === "function"
        ? txData.expiresAt.toMillis()
        : Number(txData.expiresAt || 0);

    if (Date.now() > expiresAtMs || txData.revokedAt) {
      return NextResponse.json({ error: "Transfer expired or revoked" }, { status: 410 });
    }

    const limitsSnap = await db.collection("systemConfig").doc("limits").get();
    const limits: SystemLimitsConfig = limitsSnap.exists
      ? { ...DEFAULT_SYSTEM_LIMITS, ...(limitsSnap.data() as Partial<SystemLimitsConfig>) }
      : DEFAULT_SYSTEM_LIMITS;

    const userRef = db.collection("users").doc(user.uid);
    const userSnap = await userRef.get();
    const currentUsage = Number(userSnap.data()?.storageUsage || 0);
    const quota = user.isAnonymous
      ? Math.min(limits.maxCloudStoragePerUserBytes, limits.maxTransferSizeBytesGuest)
      : limits.maxCloudStoragePerUserBytes;

    if (currentUsage + totalBytes > quota) {
      return NextResponse.json(
        { error: "Cloud storage quota exceeded for this account." },
        { status: 403 }
      );
    }

    await txRef.update({
      transferType: "cloud",
      connectionMode: "cloud_storage",
      transferStatus: "cloud_upload",
      cloudBytesStored: totalBytes,
    });

    await userRef.set(
      {
        uid: user.uid,
        storageUsage: FieldValue.increment(totalBytes),
      },
      { merge: true }
    );

    await db.collection("transferEvents").add({
      transferId,
      ownerUid: user.uid,
      eventType: "cloud_upload_authorized",
      timestamp: Timestamp.now(),
      sanitizedMetadata: { totalBytes },
    });

    return NextResponse.json({
      authorized: true,
      storagePrefix: `transfers/${transferId}/encrypted`,
      maxPartSizeBytes: 32 * 1024 * 1024,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[cloud/authorize-upload] error:", err);
    return NextResponse.json(
      { error: "Failed to authorize cloud upload" },
      { status: 500 }
    );
  }
}
