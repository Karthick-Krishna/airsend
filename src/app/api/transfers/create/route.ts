import { NextRequest, NextResponse } from "next/server";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { randomUUID } from "crypto";
import { getAdminDb, getAdminRtdb } from "@/lib/firebase/admin";
import { AuthError, getClientIp, verifyRequestUser } from "@/lib/server/auth";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { generateTransferCode, hashTransferCode } from "@/lib/server/transferCodes";
import {
  DEFAULT_SYSTEM_LIMITS,
  type CodeFormat,
  type ReceiverPolicy,
  type SystemLimitsConfig,
  type TransferFileMeta,
  type TransferType,
} from "@/types/transfer";

interface CreateTransferBody {
  files: TransferFileMeta[];
  codeFormat?: CodeFormat;
  transferType?: TransferType;
  receiverPolicy?: ReceiverPolicy;
  maxReceivers?: number;
  expiryMinutes?: number;
  passwordProtected?: boolean;
  passwordSalt?: string;
}

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequestUser(req);
    const ip = getClientIp(req);

    const rl = await checkRateLimit({
      scope: "create_transfer",
      identifier: `${user.uid}:${ip}`,
      limit: user.isAnonymous ? 15 : 60,
      windowSeconds: 300,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "Too many transfer sessions created. Please wait before trying again." },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const body = (await req.json()) as CreateTransferBody;
    if (!Array.isArray(body.files) || body.files.length === 0 || body.files.length > 5000) {
      return NextResponse.json(
        { error: "Select between 1 and 5,000 files per transfer." },
        { status: 400 }
      );
    }

    const db = getAdminDb();
    const limitsSnap = await db.collection("systemConfig").doc("limits").get();
    const limits: SystemLimitsConfig = limitsSnap.exists
      ? { ...DEFAULT_SYSTEM_LIMITS, ...(limitsSnap.data() as Partial<SystemLimitsConfig>) }
      : DEFAULT_SYSTEM_LIMITS;

    if (user.isAnonymous && !limits.allowAnonymousGuests) {
      return NextResponse.json(
        { error: "Anonymous guest transfers are currently disabled by administrator." },
        { status: 403 }
      );
    }

    const maxFileSize = user.isAnonymous
      ? limits.maxFileSizeBytesGuest
      : limits.maxFileSizeBytesRegistered;
    const maxTotalSize = user.isAnonymous
      ? limits.maxTransferSizeBytesGuest
      : limits.maxTransferSizeBytesRegistered;

    let totalSize = 0;
    const sanitizedFiles: TransferFileMeta[] = body.files.map((f, idx) => {
      const size = Number(f.size || 0);
      if (!Number.isFinite(size) || size < 0 || size > maxFileSize) {
        throw new AuthError(
          `File "${String(f.name || idx)}" exceeds the ${
            user.isAnonymous ? "guest" : "account"
          } single-file size limit.`,
          400
        );
      }
      totalSize += size;
      return {
        fileId: String(f.fileId || `f-${idx}`).slice(0, 64),
        name: String(f.name || `file-${idx}`).slice(0, 255),
        relativePath: String(f.relativePath || f.name || `file-${idx}`).slice(0, 512),
        extension: String(f.extension || "").slice(0, 24),
        size,
        mimeType: String(f.mimeType || "application/octet-stream").slice(0, 128),
      };
    });

    if (totalSize > maxTotalSize) {
      return NextResponse.json(
        {
          error: `Total transfer size exceeds the ${
            user.isAnonymous ? "guest" : "account"
          } limit.`,
        },
        { status: 400 }
      );
    }

    const codeFormat: CodeFormat =
      body.codeFormat === "alphanumeric10" ? "alphanumeric10" : "numeric6";
    const transferType: TransferType =
      body.transferType === "cloud" || body.transferType === "hybrid"
        ? body.transferType
        : "p2p";
    const receiverPolicy: ReceiverPolicy =
      body.receiverPolicy === "multi" ? "multi" : "single";
    const maxReceivers =
      receiverPolicy === "multi"
        ? Math.max(2, Math.min(25, Number(body.maxReceivers || 5)))
        : 1;

    const requestedExpiry = Number(body.expiryMinutes || limits.defaultExpiryMinutes);
    const expiryMinutes = Math.max(
      5,
      Math.min(limits.maxExpiryMinutes, requestedExpiry)
    );

    const nowMs = Date.now();
    const expiresAtMs = nowMs + expiryMinutes * 60_000;
    const transferId = randomUUID();

    // Generate unique non-colliding transfer code
    let plainCode = "";
    let codeHash = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateTransferCode(codeFormat);
      const hash = hashTransferCode(candidate);
      const existing = await db
        .collection("transfers")
        .where("transferCodeHash", "==", hash)
        .where("transferStatus", "in", [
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
        ])
        .limit(1)
        .get();
      if (existing.empty) {
        plainCode = candidate;
        codeHash = hash;
        break;
      }
    }

    if (!plainCode) {
      return NextResponse.json(
        { error: "Unable to allocate a unique transfer code. Please retry." },
        { status: 503 }
      );
    }

    const transferDoc = {
      transferId,
      ownerUid: user.uid,
      ownerDisplayName: user.displayName,
      ownerIsAnonymous: user.isAnonymous,
      transferCodeHash: codeHash,
      codeFormat,
      transferType,
      transferStatus:
        transferType === "cloud" ? "cloud_upload" : "waiting_for_receiver",
      createdAt: Timestamp.fromMillis(nowMs),
      expiresAt: Timestamp.fromMillis(expiresAtMs),
      totalSize,
      totalFiles: sanitizedFiles.length,
      files: sanitizedFiles,
      encryptionVersion: "AES-256-GCM+ECDH-P256-v1",
      receiverPolicy,
      maxReceivers,
      passwordProtected: Boolean(body.passwordProtected),
      passwordSalt: body.passwordProtected
        ? String(body.passwordSalt || "").slice(0, 64)
        : null,
      storagePath: `transfers/${transferId}/encrypted`,
      connectionMode: transferType === "cloud" ? "cloud_storage" : "pending",
      authorizedReceiverUids: [],
      approvedReceiverUids: [],
      attemptCount: 0,
      revokedAt: null,
      completedAt: null,
      cloudBytesStored: 0,
      turnRelayUsed: false,
      storageCleaned: false,
    };

    await db.collection("transfers").doc(transferId).set(transferDoc);

    // Register RTDB signaling participant ownership
    await getAdminRtdb()
      .ref(`signaling/${transferId}/participants`)
      .set({
        ownerUid: user.uid,
        createdAt: nowMs,
      });

    // Update user transfer count
    await db
      .collection("users")
      .doc(user.uid)
      .set(
        {
          uid: user.uid,
          transferCount: FieldValue.increment(1),
        },
        { merge: true }
      )
      .catch(() => {});

    await db.collection("transferEvents").add({
      transferId,
      ownerUid: user.uid,
      eventType: "session_created",
      timestamp: Timestamp.now(),
      sanitizedMetadata: {
        transferType,
        totalFiles: sanitizedFiles.length,
        totalSize,
        codeFormat,
        receiverPolicy,
      },
    });

    return NextResponse.json({
      transferId,
      code: plainCode,
      expiresAt: expiresAtMs,
      createdAt: nowMs,
      transferStatus: transferDoc.transferStatus,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[transfers/create] error:", err);
    return NextResponse.json(
      { error: "Failed to create transfer session" },
      { status: 500 }
    );
  }
}
