"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";
import {
  Check,
  Cloud,
  Copy,
  File as FileIcon,
  FolderPlus,
  KeyRound,
  Link2,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  UploadCloud,
  UserCheck,
  UserX,
  Wifi,
} from "lucide-react";
import { getFirebaseDb } from "@/lib/firebase/client";
import { ensureAuthenticatedUser, getIdToken } from "@/lib/auth/authService";
import {
  exportPublicKeyBase64,
  generateEcdhKeyPair,
  generateSaltBase64,
  generateSessionSecret,
  importPublicKeyBase64,
  wrapSecretForPeer,
} from "@/lib/crypto/encryption";
import { CloudUploadEngine } from "@/lib/cloud/cloudTransfer";
import { showLocalNotification } from "@/lib/notifications/fcm";
import {
  buildSelectedEntries,
  extractDroppedFiles,
  formatBytes,
} from "@/lib/transfer/fileUtils";
import { P2PSenderEngine } from "@/lib/webrtc/p2pEngine";
import { SignalingManager } from "@/lib/webrtc/signaling";
import { QrCodeModal } from "@/components/QrCodeModal";
import { TransferProgressCard } from "@/components/TransferProgressCard";
import type {
  CodeFormat,
  ConnectionMode,
  ReceiverPolicy,
  SelectedFileEntry,
  TransferProgressMetrics,
  TransferReceiverDocument,
  TransferStatus,
  TransferType,
} from "@/types/transfer";

interface SendPanelProps {
  onStatusNotice?: (msg: string) => void;
}

export function SendPanel({ onStatusNotice }: SendPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const engineRef = useRef<P2PSenderEngine | null>(null);
  const cloudEngineRef = useRef<CloudUploadEngine | null>(null);

  const [selectedFiles, setSelectedFiles] = useState<SelectedFileEntry[]>([]);
  const [dragging, setDragging] = useState(false);

  // Session options
  const [codeFormat, setCodeFormat] = useState<CodeFormat>("numeric6");
  const [transferType, setTransferType] = useState<TransferType>("p2p");
  const [receiverPolicy, setReceiverPolicy] = useState<ReceiverPolicy>("single");
  const [maxReceivers, setMaxReceivers] = useState<number>(5);
  const [expiryMinutes, setExpiryMinutes] = useState<number>(30);
  const [password, setPassword] = useState<string>("");

  // Active session state
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transferId, setTransferId] = useState<string | null>(null);
  const [senderUid, setSenderUid] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [sessionSecret, setSessionSecret] = useState<string | null>(null);
  const [passwordSalt, setPasswordSalt] = useState<string | undefined>(undefined);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);

  // Transfer runtime state
  const [status, setStatus] = useState<TransferStatus>("initializing");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("pending");
  const [sasCode, setSasCode] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgressMetrics | null>(null);
  const [canFallbackToCloud, setCanFallbackToCloud] = useState(false);
  const [completionSummary, setCompletionSummary] = useState<{
    totalBytes: number;
    durationSeconds: number;
    averageSpeedBps: number;
    connectionMode: ConnectionMode;
  } | null>(null);

  const [receivers, setReceivers] = useState<TransferReceiverDocument[]>([]);
  const [activePeerName, setActivePeerName] = useState<string>("Receiver");
  const [cloudUploadReady, setCloudUploadReady] = useState(false);

  const totalSize = useMemo(
    () => selectedFiles.reduce((sum, f) => sum + f.size, 0),
    [selectedFiles]
  );

  // Countdown tick
  useEffect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);

  const shareUrl = useMemo(() => {
    if (!code || typeof window === "undefined") return "";
    const cleanCode = code.replace(/-/g, "");
    const base = `${window.location.origin}/r/${encodeURIComponent(cleanCode)}`;
    return sessionSecret ? `${base}#k=${encodeURIComponent(sessionSecret)}` : base;
  }, [code, sessionSecret]);

  // Listen for incoming receivers in real time
  useEffect(() => {
    if (!transferId) return;
    const db = getFirebaseDb();
    const q = query(
      collection(db, "transferReceivers"),
      where("transferId", "==", transferId)
    );
    const unsub = onSnapshot(q, (snap) => {
      const list = snap.docs.map((d) => d.data() as TransferReceiverDocument);
      setReceivers(list);
      const pending = list.find((r) => r.receiverStatus === "pending_approval");
      if (pending) {
        showLocalNotification(
          "AirSend: Receiver Detected",
          `${pending.receiverDisplayName} wants to receive your files.`
        );
      }
    });

    const txUnsub = onSnapshot(doc(db, "transfers", transferId), (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (d.transferStatus === "expired" || d.transferStatus === "cancelled") {
        setStatus(d.transferStatus as TransferStatus);
      }
    });

    return () => {
      unsub();
      txUnsub();
    };
  }, [transferId]);

  // Cleanup active engines on unmount
  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      cloudEngineRef.current?.cancel();
    };
  }, []);

  const syncServerStatus = useCallback(
    async (
      txId: string,
      nextStatus: TransferStatus,
      extra?: {
        connectionMode?: ConnectionMode;
        averageSpeedBps?: number;
        bytesTransferred?: number;
      }
    ) => {
      try {
        const token = await getIdToken();
        await fetch(`/api/transfers/${txId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: nextStatus === "completed" ? "complete" : "status",
            status: nextStatus,
            connectionMode: extra?.connectionMode,
            turnRelayUsed: extra?.connectionMode?.startsWith("turn_"),
            averageSpeedBps: extra?.averageSpeedBps,
            bytesTransferred: extra?.bytesTransferred,
          }),
        });
      } catch {
        // Non-fatal status sync failure
      }
    },
    []
  );

  function addFiles(entries: SelectedFileEntry[]) {
    setError(null);
    setSelectedFiles((prev) => {
      const seen = new Set(prev.map((p) => `${p.relativePath}:${p.size}`));
      const unique = entries.filter(
        (e) => !seen.has(`${e.relativePath}:${e.size}`)
      );
      return [...prev, ...unique];
    });
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const entries = await extractDroppedFiles(e.dataTransfer);
    if (entries.length > 0) addFiles(entries);
  }

  function removeFile(fileId: string) {
    setSelectedFiles((prev) => prev.filter((f) => f.fileId !== fileId));
  }

  async function handleCreateTransfer() {
    if (selectedFiles.length === 0) return;
    setCreating(true);
    setError(null);

    try {
      const user = await ensureAuthenticatedUser();
      const token = await getIdToken();
      const secret = generateSessionSecret();
      const salt = password.trim() ? generateSaltBase64() : undefined;

      const res = await fetch("/api/transfers/create", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          files: selectedFiles.map((f) => ({
            fileId: f.fileId,
            name: f.name,
            relativePath: f.relativePath,
            extension: f.extension,
            size: f.size,
            mimeType: f.mimeType,
          })),
          codeFormat,
          transferType,
          receiverPolicy,
          maxReceivers: receiverPolicy === "multi" ? maxReceivers : 1,
          expiryMinutes,
          passwordProtected: Boolean(password.trim()),
          passwordSalt: salt,
        }),
      });

      const body = (await res.json()) as {
        transferId?: string;
        code?: string;
        expiresAt?: number;
        transferStatus?: TransferStatus;
        error?: string;
      };

      if (!res.ok || !body.transferId || !body.code) {
        throw new Error(body.error || "Failed to create transfer session");
      }

      setSenderUid(user.uid);
      setTransferId(body.transferId);
      setCode(body.code);
      setSessionSecret(secret);
      setPasswordSalt(salt);
      setExpiresAt(body.expiresAt || Date.now() + expiryMinutes * 60_000);
      setStatus(body.transferStatus || "waiting_for_receiver");
      setConnectionMode(transferType === "cloud" ? "cloud_storage" : "pending");
      setCompletionSummary(null);
      setCloudUploadReady(false);

      // If Cloud mode was selected upfront, start encrypted resumable upload right away
      if (transferType === "cloud") {
        void startCloudUpload(body.transferId, secret, salt);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start transfer");
    } finally {
      setCreating(false);
    }
  }

  async function startCloudUpload(
    txId: string,
    secret: string,
    salt?: string
  ) {
    setConnectionMode("cloud_storage");
    setStatus("cloud_upload");
    setCanFallbackToCloud(false);

    const cloud = new CloudUploadEngine({
      transferId: txId,
      files: selectedFiles,
      sessionSecret: secret,
      password: password.trim() || undefined,
      passwordSalt: salt,
      callbacks: {
        onStatusChange: (next, detail) => {
          setStatus(next);
          setStatusDetail(detail || null);
        },
        onProgress: (m) => setProgress(m),
        onComplete: (summary) => {
          setCloudUploadReady(true);
          setStatus("waiting_for_receiver");
          setStatusDetail(
            "Encrypted files uploaded to Cloud Storage. Share the code or link with your receiver."
          );
          onStatusNotice?.(
            `Cloud upload complete (${formatBytes(summary.totalBytes)}). Ready for receiver pickup.`
          );
        },
        onError: (err) => {
          setError(err.message);
          setStatus("failed");
        },
      },
    });
    cloudEngineRef.current = cloud;
    await cloud.start().catch(() => {});
  }

  async function handleApproveReceiver(receiver: TransferReceiverDocument) {
    if (!transferId || !senderUid) return;
    setError(null);
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/transfers/${transferId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "approve_receiver",
          receiverUid: receiver.receiverUid,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || "Failed to approve receiver");
      }

      setActivePeerName(receiver.receiverDisplayName || "Receiver");

      // If in Cloud mode, securely wrap the sessionSecret to the receiver's ECDH key
      if (transferType === "cloud" && sessionSecret) {
        const sig = new SignalingManager(transferId);
        const kp = await generateEcdhKeyPair();
        await sig.publishSenderPublicKey(await exportPublicKeyBase64(kp.publicKey));
        sig.onReceiverPublicKey(receiver.receiverUid, async (recvPubB64) => {
          try {
            const recvPub = await importPublicKeyBase64(recvPubB64);
            const wrapped = await wrapSecretForPeer({
              secretToWrap: sessionSecret,
              senderPrivateKey: kp.privateKey,
              receiverPublicKey: recvPub,
              transferId,
            });
            await sig.publishWrappedCloudKey(receiver.receiverUid, wrapped);
          } catch {
            // Receiver may already have #k= from share link
          }
        });
        return;
      }

      // Start Direct P2P / TURN Relay Transfer Engine
      engineRef.current?.dispose();
      const engine = new P2PSenderEngine({
        transferId,
        senderUid,
        receiverUid: receiver.receiverUid,
        files: selectedFiles,
        password: password.trim() || undefined,
        passwordSalt,
        callbacks: {
          onStatusChange: (next, detail) => {
            setStatus(next);
            setStatusDetail(detail || null);
            void syncServerStatus(transferId, next);
          },
          onConnectionModeChange: (mode) => {
            setConnectionMode(mode);
            void syncServerStatus(transferId, "transferring", {
              connectionMode: mode,
            });
          },
          onProgress: (m) => setProgress(m),
          onSasCode: (sas) => setSasCode(sas),
          onComplete: (summary) => {
            setCompletionSummary(summary);
            setStatus("completed");
            void syncServerStatus(transferId, "completed", {
              connectionMode: summary.connectionMode,
              averageSpeedBps: summary.averageSpeedBps,
              bytesTransferred: summary.totalBytes,
            });
            showLocalNotification(
              "AirSend: Transfer Completed",
              `Sent ${selectedFiles.length} file(s) successfully.`
            );
          },
          onError: (err, canCloud) => {
            setError(err.message);
            setCanFallbackToCloud(canCloud);
          },
        },
      });
      engineRef.current = engine;
      await engine.start();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Approval failed");
    }
  }

  async function handleRejectReceiver(receiver: TransferReceiverDocument) {
    if (!transferId) return;
    const token = await getIdToken();
    await fetch(`/api/transfers/${transferId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action: "reject_receiver",
        receiverUid: receiver.receiverUid,
      }),
    });
  }

  async function handleRegenerateCode() {
    if (!transferId) return;
    const token = await getIdToken();
    const res = await fetch(`/api/transfers/${transferId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ action: "regenerate_code" }),
    });
    if (res.ok) {
      const body = (await res.json()) as { code: string };
      setCode(body.code);
    }
  }

  async function handleRevokeSession() {
    engineRef.current?.cancel();
    cloudEngineRef.current?.cancel();
    if (transferId) {
      try {
        const token = await getIdToken();
        await fetch(`/api/transfers/${transferId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: "revoke" }),
        });
      } catch {
        // ignore
      }
    }
    resetAll();
  }

  function resetAll() {
    engineRef.current?.dispose();
    engineRef.current = null;
    cloudEngineRef.current?.cancel();
    cloudEngineRef.current = null;
    setTransferId(null);
    setCode(null);
    setSessionSecret(null);
    setExpiresAt(null);
    setProgress(null);
    setCompletionSummary(null);
    setReceivers([]);
    setSasCode(null);
    setError(null);
    setStatus("initializing");
    setStatusDetail(null);
    setConnectionMode("pending");
    setCanFallbackToCloud(false);
    setCloudUploadReady(false);
  }

  async function handleSwitchToCloudFallback() {
    if (!transferId || !sessionSecret) return;
    engineRef.current?.dispose();
    setTransferType("cloud");
    // Wrap key for any already approved receiver over RTDB
    const approved = receivers.find((r) => r.receiverStatus === "approved");
    if (approved) {
      const sig = new SignalingManager(transferId);
      const kp = await generateEcdhKeyPair();
      await sig.publishSenderPublicKey(await exportPublicKeyBase64(kp.publicKey));
      sig.onReceiverPublicKey(approved.receiverUid, async (recvPubB64) => {
        try {
          const recvPub = await importPublicKeyBase64(recvPubB64);
          const wrapped = await wrapSecretForPeer({
            secretToWrap: sessionSecret,
            senderPrivateKey: kp.privateKey,
            receiverPublicKey: recvPub,
            transferId,
          });
          await sig.publishWrappedCloudKey(approved.receiverUid, wrapped);
        } catch {
          // ignore
        }
      });
    }
    await startCloudUpload(transferId, sessionSecret, passwordSalt);
  }

  const remainingMs = expiresAt ? Math.max(0, expiresAt - nowMs) : 0;
  const remainingMin = Math.floor(remainingMs / 60_000);
  const remainingSec = Math.floor((remainingMs % 60_000) / 1000);

  const isStreamingTransfer =
    Boolean(transferId) &&
    (status === "connecting" ||
      status === "direct_connection_established" ||
      status === "turn_relay_established" ||
      status === "cloud_upload" ||
      status === "transferring" ||
      status === "paused" ||
      status === "reconnecting" ||
      status === "verifying" ||
      status === "completed" ||
      status === "failed");

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-[var(--danger)] flex items-center gap-2"
        >
          <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Pre-transfer file selection view */}
      {!transferId && (
        <div className="surface-card p-6 space-y-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => void handleDrop(e)}
            className={`rounded-2xl border-2 border-dashed p-8 text-center transition ${
              dragging
                ? "border-[var(--accent)] bg-blue-500/10"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
            }`}
          >
            <div className="mx-auto w-14 h-14 rounded-2xl bg-blue-500/10 text-[var(--accent)] flex items-center justify-center mb-3">
              <UploadCloud className="w-7 h-7" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-semibold">
              Drop files or folders to send globally
            </h2>
            <p className="text-sm text-[var(--text-muted)] mt-1 max-w-md mx-auto">
              End-to-end AES-256-GCM encrypted. Streams directly peer-to-peer at full
              speed with automatic TURN relay & Cloud fallback.
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-4 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer hover:opacity-95"
              >
                <FileIcon className="w-4 h-4" aria-hidden="true" />
                Browse Files
              </button>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-sm font-medium inline-flex items-center gap-2 cursor-pointer hover:opacity-90"
              >
                <FolderPlus className="w-4 h-4" aria-hidden="true" />
                Browse Folder
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="sr-only"
              onChange={(e) => {
                if (e.target.files?.length) {
                  addFiles(buildSelectedEntries(e.target.files));
                }
                e.target.value = "";
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              className="sr-only"
              onChange={(e) => {
                if (e.target.files?.length) {
                  addFiles(buildSelectedEntries(e.target.files));
                }
                e.target.value = "";
              }}
            />
          </div>

          {selectedFiles.length > 0 && (
            <>
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    Selected ({selectedFiles.length}{" "}
                    {selectedFiles.length === 1 ? "file" : "files"} •{" "}
                    {formatBytes(totalSize)})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSelectedFiles([])}
                    className="text-xs text-[var(--danger)] hover:underline cursor-pointer"
                  >
                    Clear all
                  </button>
                </div>

                <ul className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)]">
                  {selectedFiles.map((f) => (
                    <li
                      key={f.fileId}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm bg-[var(--bg-canvas)]"
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate">{f.relativePath}</div>
                        <div className="text-xs text-[var(--text-muted)]">
                          {f.extension ? `.${f.extension.toUpperCase()} • ` : ""}
                          {f.mimeType} • {formatBytes(f.size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeFile(f.fileId)}
                        aria-label={`Remove ${f.name}`}
                        className="min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg hover:bg-red-500/10 text-[var(--danger)] cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Transfer Configuration */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div>
                  <label htmlFor="send-engine" className="block text-xs font-medium mb-1">
                    Transfer Mode
                  </label>
                  <select
                    id="send-engine"
                    value={transferType}
                    onChange={(e) => setTransferType(e.target.value as TransferType)}
                    className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm"
                  >
                    <option value="p2p">Direct P2P (Auto TURN & Cloud)</option>
                    <option value="cloud">Encrypted Cloud (Async Pickup)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="send-code-fmt" className="block text-xs font-medium mb-1">
                    Code Format
                  </label>
                  <select
                    id="send-code-fmt"
                    value={codeFormat}
                    onChange={(e) => setCodeFormat(e.target.value as CodeFormat)}
                    className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm"
                  >
                    <option value="numeric6">6-Digit Numeric</option>
                    <option value="alphanumeric10">10-Char High Security</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="send-policy" className="block text-xs font-medium mb-1">
                    Receivers
                  </label>
                  <select
                    id="send-policy"
                    value={receiverPolicy}
                    onChange={(e) =>
                      setReceiverPolicy(e.target.value as ReceiverPolicy)
                    }
                    className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm"
                  >
                    <option value="single">Single Receiver</option>
                    <option value="multi">Multiple Receivers (Up to {maxReceivers})</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="send-expiry" className="block text-xs font-medium mb-1">
                    Expiry Window
                  </label>
                  <select
                    id="send-expiry"
                    value={expiryMinutes}
                    onChange={(e) => setExpiryMinutes(Number(e.target.value))}
                    className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm"
                  >
                    <option value={10}>10 minutes</option>
                    <option value={30}>30 minutes</option>
                    <option value={60}>1 hour</option>
                    <option value={360}>6 hours</option>
                    <option value={1440}>24 hours</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex-1 min-w-60">
                  <label
                    htmlFor="send-password"
                    className="block text-xs font-medium mb-1 flex items-center gap-1"
                  >
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                    Optional Transfer Password
                  </label>
                  <input
                    id="send-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Leave blank for link/ECDH key only"
                    className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-sm"
                  />
                </div>

                {receiverPolicy === "multi" && (
                  <div className="w-32">
                    <label htmlFor="send-max-recv" className="block text-xs font-medium mb-1">
                      Max Receivers
                    </label>
                    <input
                      id="send-max-recv"
                      type="number"
                      min={2}
                      max={25}
                      value={maxReceivers}
                      onChange={(e) => setMaxReceivers(Number(e.target.value))}
                      className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm"
                    />
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void handleCreateTransfer()}
                  disabled={creating}
                  className="min-h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-6 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer hover:opacity-95 disabled:opacity-50"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  {creating ? "Generating Secure Session..." : "Generate Transfer Code"}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Active Code & Receiver Approval Card */}
      {transferId && code && (
        <div className="surface-card p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs uppercase tracking-widest text-[var(--text-muted)] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                Active Transfer Code
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3">
                <span className="font-mono text-3xl sm:text-4xl font-bold tracking-[0.2em]">
                  {code}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(code);
                    setCopiedCode(true);
                    setTimeout(() => setCopiedCode(false), 1800);
                  }}
                  className="min-h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedCode ? (
                    <Check className="w-3.5 h-3.5 text-[var(--success)]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copiedCode ? "Copied" : "Copy Code"}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="surface-elevated px-3.5 py-2 text-xs font-mono">
                Expires in {remainingMin}:{remainingSec.toString().padStart(2, "0")}
              </div>
              <button
                type="button"
                onClick={() => setQrOpen(true)}
                className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <QrCode className="w-4 h-4" aria-hidden="true" />
                QR Code
              </button>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(shareUrl);
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 1800);
                }}
                className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedLink ? (
                  <Check className="w-4 h-4 text-[var(--success)]" aria-hidden="true" />
                ) : (
                  <Link2 className="w-4 h-4" aria-hidden="true" />
                )}
                {copiedLink ? "Link Copied" : "Share Link"}
              </button>
              <button
                type="button"
                onClick={() => void handleRegenerateCode()}
                className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                New Code
              </button>
              <button
                type="button"
                onClick={() => void handleRevokeSession()}
                className="min-h-10 rounded-xl border border-red-500/30 bg-red-500/10 text-[var(--danger)] px-3 text-xs font-medium cursor-pointer"
              >
                Revoke
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1">
              {transferType === "cloud" ? (
                <Cloud className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
              ) : (
                <Wifi className="w-3.5 h-3.5 text-[var(--success)]" aria-hidden="true" />
              )}
              {transferType === "cloud"
                ? cloudUploadReady
                  ? "Encrypted Cloud package ready for receiver download"
                  : "Uploading encrypted chunks to Cloud Storage..."
                : "Direct WebRTC P2P ready — waiting for receiver to enter code"}
            </span>
          </div>

          {/* Incoming receiver approvals */}
          {receivers.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Receiver Requests ({receivers.length})
              </h3>
              <ul className="space-y-2">
                {receivers.map((r) => (
                  <li
                    key={r.receiverId}
                    className="surface-elevated p-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-sm font-medium">
                        {r.receiverDisplayName}
                      </div>
                      <div className="text-xs text-[var(--text-muted)] capitalize">
                        Status: {r.receiverStatus.replace(/_/g, " ")}
                      </div>
                    </div>
                    {r.receiverStatus === "pending_approval" && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleApproveReceiver(r)}
                          className="min-h-9 rounded-lg bg-[var(--success)] text-white px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRejectReceiver(r)}
                          className="min-h-9 rounded-lg border border-red-500/30 bg-red-500/10 text-[var(--danger)] px-3 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                          Reject
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {isStreamingTransfer && (
        <TransferProgressCard
          role="sender"
          status={status}
          statusDetail={statusDetail}
          connectionMode={connectionMode}
          peerLabel={activePeerName}
          sasCode={sasCode}
          progress={progress}
          totalBytes={totalSize}
          totalFiles={selectedFiles.length}
          completionSummary={completionSummary}
          canFallbackToCloud={canFallbackToCloud}
          onPause={() => {
            engineRef.current?.pause();
            cloudEngineRef.current?.pause();
          }}
          onResume={() => {
            engineRef.current?.resume();
            cloudEngineRef.current?.resume();
          }}
          onCancel={() => void handleRevokeSession()}
          onSwitchToCloud={() => void handleSwitchToCloudFallback()}
          onReset={resetAll}
        />
      )}

      <QrCodeModal
        open={qrOpen}
        onClose={() => setQrOpen(false)}
        code={code || ""}
        shareUrl={shareUrl}
      />
    </div>
  );
}
