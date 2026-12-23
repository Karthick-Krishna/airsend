import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminMessaging, getAdminRtdb } from "@/lib/firebase/admin";
import { AuthError, getClientIp, verifyRequestUser } from "@/lib/server/auth";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { hashTransferCode, normalizeTransferCode } from "@/lib/server/transferCodes";
import { DEFAULT_SYSTEM_LIMITS, type SystemLimitsConfig } from "@/types/transfer";

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequestUser(req);
    const ip = getClientIp(req);

    // Rate-limit code resolution by IP and UID to prevent brute-force guessing
    const [ipLimit, uidLimit] = await Promise.all([
      checkRateLimit({
        scope: "resolve_code_ip",
        identifier: ip,
        limit: 20,
        windowSeconds: 300,
      }),
      checkRateLimit({
        scope: "resolve_code_uid",
        identifier: user.uid,
        limit: 15,
        windowSeconds: 300,
      }),
    ]);

    if (!ipLimit.allowed || !uidLimit.allowed) {
      const retry = Math.max(ipLimit.retryAfterSeconds, uidLimit.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many code verification attempts. Please wait and try again." },
        { status: 429, headers: { "Retry-After": String(retry) } }
      );
    }

    const body = (await req.json()) as { code?: string };
    const normalized = normalizeTransferCode(String(body.code || ""));
    if (normalized.length < 6 || normalized.length > 16) {
      return NextResponse.json(
        { error: "Enter a valid 6-digit or 10-character transfer code." },
        { status: 400 }
      );
    }

    const db = getAdminDb();
    const limitsSnap = await db.collection("systemConfig").doc("limits").get();
    const limits: SystemLimitsConfig = limitsSnap.exists
      ? { ...DEFAULT_SYSTEM_LIMITS, ...(limitsSnap.data() as Partial<SystemLimitsConfig>) }
      : DEFAULT_SYSTEM_LIMITS;

    const codeHash = hashTransferCode(normalized);
    const snap = await db
      .collection("transfers")
      .where("transferCodeHash", "==", codeHash)
      .orderBy("createdAt", "desc")
      .limit(1)
      .get();

    if (snap.empty) {
      return NextResponse.json(
        { error: "Transfer code not found or has already expired." },
        { status: 404 }
      );
    }

    const docRef = snap.docs[0]!;
    const data = docRef.data();
    const transferId = docRef.id;

    if (data.revokedAt || data.transferStatus === "cancelled") {
      return NextResponse.json(
        { error: "This transfer session was revoked by the sender." },
        { status: 410 }
      );
    }

    const expiresAtMs =
      data.expiresAt && typeof data.expiresAt.toMillis === "function"
        ? data.expiresAt.toMillis()
        : Number(data.expiresAt || 0);

    if (Date.now() > expiresAtMs || data.transferStatus === "expired") {
      await docRef.ref.update({ transferStatus: "expired" });
      return NextResponse.json(
        { error: "This transfer code has expired." },
        { status: 410 }
      );
    }

    if (Number(data.attemptCount || 0) >= limits.maxCodeVerificationAttempts * 4) {
      return NextResponse.json(
        { error: "Session locked due to excessive connection attempts." },
        { status: 429 }
      );
    }

    const approvedList: string[] = Array.isArray(data.approvedReceiverUids)
      ? data.approvedReceiverUids
      : [];
    const isAlreadyApproved = approvedList.includes(user.uid);
    const isOwner = data.ownerUid === user.uid;

    if (
      !isOwner &&
      !isAlreadyApproved &&
      approvedList.length >= Number(data.maxReceivers || 1)
    ) {
      return NextResponse.json(
        { error: "Maximum number of receivers reached for this transfer code." },
        { status: 403 }
      );
    }

    const receiverDocId = `${transferId}_${user.uid}`;
    const receiverRef = db.collection("transferReceivers").doc(receiverDocId);
    const existingReceiver = await receiverRef.get();

    if (!existingReceiver.exists) {
      await receiverRef.set({
        receiverId: receiverDocId,
        transferId,
        ownerUid: data.ownerUid,
        receiverUid: user.uid,
        receiverDisplayName: user.displayName,
        receiverStatus: isOwner ? "approved" : "pending_approval",
        acceptedAt: Timestamp.now(),
        approvedAt: isOwner ? Timestamp.now() : null,
        completedAt: null,
        bytesTransferred: 0,
        connectionMode: data.connectionMode || "pending",
      });
    }

    // Authorize receiver to read metadata & participate in RTDB signaling
    await docRef.ref.update({
      authorizedReceiverUids: FieldValue.arrayUnion(user.uid),
      ...(data.transferStatus === "waiting_for_receiver"
        ? { transferStatus: "awaiting_approval" }
        : {}),
      attemptCount: FieldValue.increment(1),
    });

    await getAdminRtdb()
      .ref(`signaling/${transferId}/participants/receivers/${user.uid}`)
      .set(true);

    // Notify sender via FCM if tokens exist
    if (!isOwner) {
      const ownerSnap = await db.collection("users").doc(String(data.ownerUid)).get();
      const tokens = ownerSnap.data()?.fcmTokens;
      if (Array.isArray(tokens) && tokens.length > 0) {
        await getAdminMessaging()
          .sendEachForMulticast({
            tokens,
            notification: {
              title: "AirSend: Receiver Ready",
              body: `${user.displayName} entered your transfer code and is awaiting approval.`,
            },
            data: { transferId },
          })
          .catch(() => {});
      }
    }

    await db.collection("transferEvents").add({
      transferId,
      ownerUid: String(data.ownerUid),
      eventType: "receiver_joined",
      timestamp: Timestamp.now(),
      sanitizedMetadata: {
        receiverUid: user.uid,
      },
    });

    return NextResponse.json({
      transferId,
      ownerUid: data.ownerUid,
      ownerDisplayName: data.ownerDisplayName || "AirSend Sender",
      transferType: data.transferType,
      transferStatus:
        data.transferStatus === "waiting_for_receiver"
          ? "awaiting_approval"
          : data.transferStatus,
      connectionMode: data.connectionMode,
      expiresAt: expiresAtMs,
      totalSize: data.totalSize,
      totalFiles: data.totalFiles,
      files: data.files,
      passwordProtected: Boolean(data.passwordProtected),
      passwordSalt: data.passwordSalt || null,
      receiverStatus: isOwner
        ? "approved"
        : existingReceiver.exists
        ? existingReceiver.data()!.receiverStatus
        : "pending_approval",
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[transfers/resolve] error:", err);
    return NextResponse.json(
      { error: "Failed to resolve transfer code" },
      { status: 500 }
    );
  }
}
