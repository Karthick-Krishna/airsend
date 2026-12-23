import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminRtdb, getAdminStorage } from "@/lib/firebase/admin";

export async function cleanupExpiredTransfers(limitCount = 50): Promise<{
  expiredCount: number;
  deletedStorageObjects: number;
}> {
  const db = getAdminDb();
  const rtdb = getAdminRtdb();
  const bucket = getAdminStorage().bucket();
  const nowTs = Timestamp.now();

  const snapshot = await db
    .collection("transfers")
    .where("expiresAt", "<=", nowTs)
    .limit(limitCount)
    .get();

  let expiredCount = 0;
  let deletedStorageObjects = 0;

  for (const docSnap of snapshot.docs) {
    const data = docSnap.data();
    const status = String(data.transferStatus || "");
    if (status === "expired" && data.storageCleaned === true) {
      continue;
    }

    const transferId = docSnap.id;

    // Delete any encrypted Cloud Storage objects under transfers/{transferId}/
    try {
      const [files] = await bucket.getFiles({
        prefix: `transfers/${transferId}/`,
      });
      if (files.length > 0) {
        await Promise.allSettled(files.map((f) => f.delete()));
        deletedStorageObjects += files.length;
      }
    } catch {
      // Bucket may have no files or storage not configured yet
    }

    // Delete ephemeral RTDB signaling
    await rtdb.ref(`signaling/${transferId}`).remove().catch(() => {});

    // Decrement owner storageUsage if cloud transfer used storage
    if (data.ownerUid && Number(data.cloudBytesStored || 0) > 0) {
      const ownerRef = db.collection("users").doc(String(data.ownerUid));
      await db.runTransaction(async (tx) => {
        const ownerSnap = await tx.get(ownerRef);
        if (ownerSnap.exists) {
          const cur = Number(ownerSnap.data()!.storageUsage || 0);
          tx.update(ownerRef, {
            storageUsage: Math.max(0, cur - Number(data.cloudBytesStored || 0)),
          });
        }
      }).catch(() => {});
    }

    const nextStatus =
      status === "completed" || status === "cancelled" ? status : "expired";

    await docSnap.ref.update({
      transferStatus: nextStatus,
      storageCleaned: true,
      cloudBytesStored: 0,
      cleanedAt: Timestamp.now(),
    });

    await db.collection("transferEvents").add({
      transferId,
      ownerUid: String(data.ownerUid || ""),
      eventType: "storage_cleaned",
      timestamp: Timestamp.now(),
      sanitizedMetadata: {
        previousStatus: status,
        nextStatus,
      },
    });

    expiredCount++;
  }

  return { expiredCount, deletedStorageObjects };
}
