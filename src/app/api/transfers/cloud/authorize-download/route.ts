import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminStorage } from "@/lib/firebase/admin";
import { AuthError, verifyRequestUser } from "@/lib/server/auth";
import type { TransferFileMeta } from "@/types/transfer";

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequestUser(req);
    const body = (await req.json()) as { transferId?: string };
    const transferId = String(body.transferId || "");

    if (!transferId) {
      return NextResponse.json({ error: "Missing transferId" }, { status: 400 });
    }

    const db = getAdminDb();
    const txRef = db.collection("transfers").doc(transferId);
    const txSnap = await txRef.get();
    if (!txSnap.exists) {
      return NextResponse.json({ error: "Transfer not found" }, { status: 404 });
    }

    const data = txSnap.data()!;
    const approved: string[] = Array.isArray(data.approvedReceiverUids)
      ? data.approvedReceiverUids
      : [];

    if (data.ownerUid !== user.uid && !approved.includes(user.uid)) {
      return NextResponse.json(
        { error: "Receiver approval required before downloading files" },
        { status: 403 }
      );
    }

    const expiresAtMs =
      data.expiresAt && typeof data.expiresAt.toMillis === "function"
        ? data.expiresAt.toMillis()
        : Number(data.expiresAt || 0);

    if (Date.now() > expiresAtMs || data.revokedAt || data.transferStatus === "expired") {
      return NextResponse.json({ error: "Transfer expired or revoked" }, { status: 410 });
    }

    const bucket = getAdminStorage().bucket();
    const files: TransferFileMeta[] = Array.isArray(data.files) ? data.files : [];
    const downloadUrls: Record<string, string[]> = {};
    const signedUrlExpiry = Date.now() + 15 * 60_000; // 15-minute short-lived download access

    for (const f of files) {
      const prefix = `transfers/${transferId}/encrypted/${f.fileId}/`;
      const [storageFiles] = await bucket.getFiles({ prefix });
      storageFiles.sort((a, b) => a.name.localeCompare(b.name));

      const urls = await Promise.all(
        storageFiles.map(async (fileObj) => {
          const [signedUrl] = await fileObj.getSignedUrl({
            action: "read",
            expires: signedUrlExpiry,
          });
          return signedUrl;
        })
      );
      downloadUrls[f.fileId] = urls;
    }

    await txRef.update({
      transferStatus: "cloud_download",
      connectionMode: "cloud_storage",
    });

    await db.collection("transferEvents").add({
      transferId,
      ownerUid: String(data.ownerUid),
      eventType: "cloud_download_authorized",
      timestamp: Timestamp.now(),
      sanitizedMetadata: { receiverUid: user.uid, expiresAt: signedUrlExpiry },
    });

    return NextResponse.json({
      downloadUrls,
      expiresAt: signedUrlExpiry,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[cloud/authorize-download] error:", err);
    return NextResponse.json(
      { error: "Failed to authorize cloud download" },
      { status: 500 }
    );
  }
}
