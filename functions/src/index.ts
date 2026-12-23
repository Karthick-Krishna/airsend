import { onSchedule } from "firebase-functions/v2/scheduler";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { getStorage } from "firebase-admin/storage";
import { createHmac } from "crypto";

initializeApp();

/**
 * Scheduled Cloud Function (runs every 15 minutes):
 * - Expires timed-out transfer sessions
 * - Deletes temporary encrypted files in Firebase Cloud Storage
 * - Cleans up stale WebRTC signaling nodes in Realtime Database
 * - Reclaims user storageUsage quotas
 */
export const cleanupExpiredTransfers = onSchedule(
  {
    schedule: "every 15 minutes",
    region: "us-central1",
    timeoutSeconds: 300,
  },
  async () => {
    const db = getFirestore();
    const rtdb = getDatabase();
    const bucket = getStorage().bucket();
    const now = Timestamp.now();

    const expiredSnap = await db
      .collection("transfers")
      .where("expiresAt", "<=", now)
      .limit(100)
      .get();

    for (const docSnap of expiredSnap.docs) {
      const data = docSnap.data();
      if (data.storageCleaned === true) continue;

      const transferId = docSnap.id;

      try {
        const [files] = await bucket.getFiles({
          prefix: `transfers/${transferId}/`,
        });
        if (files.length > 0) {
          await Promise.allSettled(files.map((f) => f.delete()));
        }
      } catch {
        // Bucket might not exist or already empty
      }

      await rtdb.ref(`signaling/${transferId}`).remove().catch(() => {});

      const storedBytes = Number(data.cloudBytesStored || 0);
      if (data.ownerUid && storedBytes > 0) {
        const ownerRef = db.collection("users").doc(String(data.ownerUid));
        await db.runTransaction(async (tx) => {
          const ownerSnap = await tx.get(ownerRef);
          if (ownerSnap.exists) {
            const current = Number(ownerSnap.data()!.storageUsage || 0);
            tx.update(ownerRef, {
              storageUsage: Math.max(0, current - storedBytes),
            });
          }
        }).catch(() => {});
      }

      const prevStatus = String(data.transferStatus || "");
      const nextStatus =
        prevStatus === "completed" || prevStatus === "cancelled"
          ? prevStatus
          : "expired";

      await docSnap.ref.update({
        transferStatus: nextStatus,
        storageCleaned: true,
        cloudBytesStored: 0,
        cleanedAt: Timestamp.now(),
      });

      await db.collection("transferEvents").add({
        transferId,
        ownerUid: String(data.ownerUid || ""),
        eventType: "scheduled_cleanup",
        timestamp: Timestamp.now(),
        sanitizedMetadata: { previousStatus: prevStatus, nextStatus },
      });
    }
  }
);

/**
 * Callable Cloud Function for generating temporary TURN credentials
 * (redundant backup to /api/turn/credentials for direct Firebase SDK callers).
 */
export const generateTurnCredentials = onCall(
  {
    region: "us-central1",
    secrets: ["TURN_CREDENTIAL_SECRET"],
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required");
    }
    const transferId = String(request.data?.transferId || "");
    if (!transferId) {
      throw new HttpsError("invalid-argument", "transferId is required");
    }

    const txSnap = await getFirestore()
      .collection("transfers")
      .doc(transferId)
      .get();
    if (!txSnap.exists) {
      throw new HttpsError("not-found", "Transfer session not found");
    }

    const data = txSnap.data()!;
    const authorized: string[] = Array.isArray(data.authorizedReceiverUids)
      ? data.authorizedReceiverUids
      : [];
    if (
      data.ownerUid !== request.auth.uid &&
      !authorized.includes(request.auth.uid)
    ) {
      throw new HttpsError("permission-denied", "Not authorized for transfer");
    }

    const turnSecret = process.env.TURN_CREDENTIAL_SECRET || "";
    const turnUrls = (process.env.TURN_URLS || "")
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);

    const ttl = 3600;
    const expiryUnix = Math.floor(Date.now() / 1000) + ttl;
    const username = `${expiryUnix}:${request.auth.uid.slice(0, 20)}`;
    const credential = turnSecret
      ? createHmac("sha1", turnSecret).update(username).digest("base64")
      : "";

    return {
      iceServers: [
        {
          urls: [
            "stun:stun.l.google.com:19302",
            "stun:stun.cloudflare.com:3478",
          ],
        },
        ...(turnUrls.length > 0 && turnSecret
          ? [{ urls: turnUrls, username, credential }]
          : []),
      ],
      ttl,
      expiresAt: expiryUnix * 1000,
    };
  }
);
