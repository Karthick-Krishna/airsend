import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminRtdb, getAdminStorage } from "@/lib/firebase/admin";
import { AuthError, verifyRequestUser } from "@/lib/server/auth";
import { generateTransferCode, hashTransferCode } from "@/lib/server/transferCodes";
import type { ConnectionMode, TransferFileMeta, TransferStatus } from "@/types/transfer";

const VALID_STATUSES = new Set<TransferStatus>([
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
  "completed",
  "failed",
  "expired",
  "cancelled",
]);

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ transferId: string }> }
) {
  try {
    const user = await verifyRequestUser(req);
    const { transferId } = await context.params;
    const db = getAdminDb();
    const docRef = db.collection("transfers").doc(transferId);
    const snap = await docRef.get();

    if (!snap.exists) {
      return NextResponse.json({ error: "Transfer not found" }, { status: 404 });
    }

    const data = snap.data()!;
    const isOwner = data.ownerUid === user.uid;
    const authorizedReceivers: string[] = Array.isArray(data.authorizedReceiverUids)
      ? data.authorizedReceiverUids
      : [];
    const approvedReceivers: string[] = Array.isArray(data.approvedReceiverUids)
      ? data.approvedReceiverUids
      : [];

    if (!isOwner && !authorizedReceivers.includes(user.uid) && !user.isAdmin) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = (await req.json()) as {
      action: string;
      receiverUid?: string;
      status?: TransferStatus;
      connectionMode?: ConnectionMode;
      files?: TransferFileMeta[];
      averageSpeedBps?: number;
      bytesTransferred?: number;
      turnRelayUsed?: boolean;
    };

    switch (body.action) {
      case "approve_receiver": {
        if (!isOwner) {
          return NextResponse.json({ error: "Only sender can approve receivers" }, { status: 403 });
        }
        const targetUid = String(body.receiverUid || "");
        if (!targetUid || !authorizedReceivers.includes(targetUid)) {
          return NextResponse.json({ error: "Invalid receiver" }, { status: 400 });
        }
        if (
          !approvedReceivers.includes(targetUid) &&
          approvedReceivers.length >= Number(data.maxReceivers || 1)
        ) {
          return NextResponse.json(
            { error: "Receiver limit reached" },
            { status: 400 }
          );
        }

        await docRef.update({
          approvedReceiverUids: FieldValue.arrayUnion(targetUid),
          transferStatus:
            data.transferType === "cloud" && data.cloudReady
              ? "cloud_download"
              : "connecting",
        });

        await db
          .collection("transferReceivers")
          .doc(`${transferId}_${targetUid}`)
          .update({
            receiverStatus: "approved",
            approvedAt: Timestamp.now(),
          });

        await db.collection("transferEvents").add({
          transferId,
          ownerUid: data.ownerUid,
          eventType: "receiver_approved",
          timestamp: Timestamp.now(),
          sanitizedMetadata: { receiverUid: targetUid },
        });

        return NextResponse.json({ ok: true, approvedUid: targetUid });
      }

      case "reject_receiver": {
        if (!isOwner) {
          return NextResponse.json({ error: "Only sender can reject receivers" }, { status: 403 });
        }
        const targetUid = String(body.receiverUid || "");
        if (!targetUid) {
          return NextResponse.json({ error: "Invalid receiver" }, { status: 400 });
        }

        await docRef.update({
          authorizedReceiverUids: FieldValue.arrayRemove(targetUid),
          approvedReceiverUids: FieldValue.arrayRemove(targetUid),
        });

        await db
          .collection("transferReceivers")
          .doc(`${transferId}_${targetUid}`)
          .update({
            receiverStatus: "rejected",
          });

        await getAdminRtdb()
          .ref(`signaling/${transferId}/participants/receivers/${targetUid}`)
          .remove()
          .catch(() => {});

        return NextResponse.json({ ok: true, rejectedUid: targetUid });
      }

      case "regenerate_code": {
        if (!isOwner) {
          return NextResponse.json({ error: "Only sender can regenerate code" }, { status: 403 });
        }
        const format = data.codeFormat === "alphanumeric10" ? "alphanumeric10" : "numeric6";
        const newCode = generateTransferCode(format);
        await docRef.update({
          transferCodeHash: hashTransferCode(newCode),
          attemptCount: 0,
        });
        await db.collection("transferEvents").add({
          transferId,
          ownerUid: data.ownerUid,
          eventType: "code_regenerated",
          timestamp: Timestamp.now(),
          sanitizedMetadata: {},
        });
        return NextResponse.json({ ok: true, code: newCode });
      }

      case "revoke": {
        if (!isOwner && !user.isAdmin) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        await docRef.update({
          transferStatus: "cancelled",
          revokedAt: Timestamp.now(),
        });
        await getAdminRtdb().ref(`signaling/${transferId}`).remove().catch(() => {});
        try {
          const bucket = getAdminStorage().bucket();
          const [files] = await bucket.getFiles({ prefix: `transfers/${transferId}/` });
          await Promise.allSettled(files.map((f) => f.delete()));
        } catch {
          // ignore
        }
        await db.collection("transferEvents").add({
          transferId,
          ownerUid: data.ownerUid,
          eventType: "transfer_revoked",
          timestamp: Timestamp.now(),
          sanitizedMetadata: { byUid: user.uid },
        });
        return NextResponse.json({ ok: true });
      }

      case "cloud_upload_complete": {
        if (!isOwner) {
          return NextResponse.json({ error: "Only sender can finalize cloud upload" }, { status: 403 });
        }
        if (!Array.isArray(body.files)) {
          return NextResponse.json({ error: "Missing files metadata" }, { status: 400 });
        }
        const nextStatus: TransferStatus =
          approvedReceivers.length > 0 ? "cloud_download" : "waiting_for_receiver";
        await docRef.update({
          files: body.files,
          cloudReady: true,
          transferType: "cloud",
          connectionMode: "cloud_storage",
          transferStatus: nextStatus,
        });
        return NextResponse.json({ ok: true, transferStatus: nextStatus });
      }

      case "status": {
        if (!isOwner && !approvedReceivers.includes(user.uid)) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        if (!body.status || !VALID_STATUSES.has(body.status)) {
          return NextResponse.json({ error: "Invalid status" }, { status: 400 });
        }
        const patch: Record<string, unknown> = {
          transferStatus: body.status,
        };
        if (body.connectionMode) patch.connectionMode = body.connectionMode;
        if (typeof body.turnRelayUsed === "boolean") {
          patch.turnRelayUsed = body.turnRelayUsed;
        }
        if (typeof body.bytesTransferred === "number") {
          patch.bytesTransferred = body.bytesTransferred;
        }
        if (typeof body.averageSpeedBps === "number") {
          patch.averageSpeedBps = body.averageSpeedBps;
        }
        await docRef.update(patch);
        return NextResponse.json({ ok: true });
      }

      case "complete": {
        if (!isOwner && !approvedReceivers.includes(user.uid)) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        await docRef.update({
          transferStatus: "completed",
          completedAt: Timestamp.now(),
          ...(body.connectionMode ? { connectionMode: body.connectionMode } : {}),
          ...(typeof body.averageSpeedBps === "number"
            ? { averageSpeedBps: body.averageSpeedBps }
            : {}),
          ...(typeof body.bytesTransferred === "number"
            ? { bytesTransferred: body.bytesTransferred }
            : {}),
        });

        if (!isOwner) {
          await db
            .collection("transferReceivers")
            .doc(`${transferId}_${user.uid}`)
            .update({
              receiverStatus: "completed",
              completedAt: Timestamp.now(),
              bytesTransferred: body.bytesTransferred ?? data.totalSize,
              connectionMode: body.connectionMode ?? data.connectionMode,
            })
            .catch(() => {});
        }

        await getAdminRtdb().ref(`signaling/${transferId}`).remove().catch(() => {});

        await db.collection("transferEvents").add({
          transferId,
          ownerUid: data.ownerUid,
          eventType: "transfer_completed",
          timestamp: Timestamp.now(),
          sanitizedMetadata: {
            connectionMode: body.connectionMode ?? data.connectionMode,
            bytesTransferred: body.bytesTransferred ?? data.totalSize,
          },
        });

        return NextResponse.json({ ok: true });
      }

      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[transfers/[transferId]] error:", err);
    return NextResponse.json(
      { error: "Failed to update transfer session" },
      { status: 500 }
    );
  }
}
