"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Lock,
  QrCode,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { getFirebaseDb } from "@/lib/firebase/client";
import { ensureAuthenticatedUser, getIdToken } from "@/lib/auth/authService";
import {
  exportPublicKeyBase64,
  generateEcdhKeyPair,
  importPublicKeyBase64,
  unwrapSecretFromPeer,
} from "@/lib/crypto/encryption";
import { CloudDownloadEngine } from "@/lib/cloud/cloudTransfer";
import { formatBytes } from "@/lib/transfer/fileUtils";
import { P2PReceiverEngine } from "@/lib/webrtc/p2pEngine";
import { SignalingManager } from "@/lib/webrtc/signaling";
import { QrScannerModal } from "@/components/QrScannerModal";
import {
  TransferProgressCard,
  type ReceivedFileResult,
} from "@/components/TransferProgressCard";
import type {
  ConnectionMode,
  TransferFileMeta,
  TransferProgressMetrics,
  TransferStatus,
  TransferType,
} from "@/types/transfer";

interface ResolvedSession {
  transferId: string;
  ownerUid: string;
  ownerDisplayName: string;
  transferType: TransferType;
  transferStatus: TransferStatus;
  connectionMode: ConnectionMode;
  expiresAt: number;
  totalSize: number;
  totalFiles: number;
  files: TransferFileMeta[];
  passwordProtected: boolean;
  passwordSalt: string | null;
  receiverStatus: string;
}

interface ReceivePanelProps {
  initialCode?: string;
}

export function ReceivePanel({ initialCode = "" }: ReceivePanelProps) {
  const p2pRef = useRef<P2PReceiverEngine | null>(null);
  const cloudRef = useRef<CloudDownloadEngine | null>(null);

  const [codeInput, setCodeInput] = useState(initialCode);
  const [urlSecret, setUrlSecret] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);

  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receiverUid, setReceiverUid] = useState<string | null>(null);
  const [session, setSession] = useState<ResolvedSession | null>(null);
  const [directoryHandle, setDirectoryHandle] =
    useState<FileSystemDirectoryHandle | null>(null);

  const [accepted, setAccepted] = useState(false);
  const [status, setStatus] = useState<TransferStatus>("awaiting_approval");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("pending");
  const [sasCode, setSasCode] = useState<string | null>(null);
  const [progress, setProgress] = useState<TransferProgressMetrics | null>(null);
  const [receivedFiles, setReceivedFiles] = useState<ReceivedFileResult[]>([]);
  const [completionSummary, setCompletionSummary] = useState<{
    totalBytes: number;
    durationSeconds: number;
    averageSpeedBps: number;
    connectionMode: ConnectionMode;
  } | null>(null);

  // Extract #k=<sessionSecret> from URL fragment if opened via share link or QR
  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash;
    if (hash.includes("k=")) {
      const params = new URLSearchParams(hash.slice(1));
      const k = params.get("k");
      if (k) setUrlSecret(k);
    }
  }, []);

  useEffect(() => {
    return () => {
      p2pRef.current?.dispose();
      cloudRef.current?.cancel();
    };
  }, []);

  const startReceivingEngine = useCallback(
    async (
      resolved: ResolvedSession,
      uid: string,
      activeType: TransferType
    ) => {
      setError(null);
      if (activeType === "cloud") {
        let secret = urlSecret;
        if (!secret) {
          // Wait for sender to wrap cloud secret via ECDH over RTDB
          setStatus("connecting");
          setStatusDetail("Completing end-to-end key exchange with sender...");
          secret = await new Promise<string>((resolve, reject) => {
            const sig = new SignalingManager(resolved.transferId);
            let senderPubKeyB64: string | null = null;
            let wrappedKey: string | null = null;
            let kp: CryptoKeyPair | null = null;

            const timeout = setTimeout(() => {
              sig.dispose();
              reject(
                new Error(
                  "Decryption key missing. Open the encrypted share link or scan the QR code from the sender."
                )
              );
            }, 15_000);

            async function tryUnwrap() {
              if (!senderPubKeyB64 || !wrappedKey || !kp) return;
              try {
                const senderPub = await importPublicKeyBase64(senderPubKeyB64);
                const plainSecret = await unwrapSecretFromPeer({
                  wrappedPayload: wrappedKey,
                  receiverPrivateKey: kp.privateKey,
                  senderPublicKey: senderPub,
                  transferId: resolved.transferId,
                });
                clearTimeout(timeout);
                sig.dispose();
                resolve(plainSecret);
              } catch (err) {
                clearTimeout(timeout);
                sig.dispose();
                reject(err);
              }
            }

            void generateEcdhKeyPair().then(async (pair) => {
              kp = pair;
              await sig.publishReceiverPublicKey(
                uid,
                await exportPublicKeyBase64(pair.publicKey)
              );
              sig.onSenderPublicKey((k) => {
                senderPubKeyB64 = k;
                void tryUnwrap();
              });
              sig.onWrappedCloudKey(uid, (w) => {
                wrappedKey = w;
                void tryUnwrap();
              });
            });
          });
        }

        setConnectionMode("cloud_storage");
        const cloud = new CloudDownloadEngine({
          transferId: resolved.transferId,
          files: resolved.files,
          sessionSecret: secret,
          password: password.trim() || undefined,
          passwordSalt: resolved.passwordSalt || undefined,
          directoryHandle,
          callbacks: {
            onStatusChange: (s, d) => {
              setStatus(s);
              setStatusDetail(d || null);
            },
            onProgress: (m) => setProgress(m),
            onFileReceived: (entry) => {
              setReceivedFiles((prev) => [...prev, entry]);
            },
            onComplete: (summary) => {
              setCompletionSummary({
                ...summary,
                connectionMode: "cloud_storage",
              });
              setStatus("completed");
            },
            onError: (err) => setError(err.message),
          },
        });
        cloudRef.current = cloud;
        await cloud.start();
        return;
      }

      // Start Direct P2P / TURN Receiver Engine
      p2pRef.current?.dispose();
      const p2p = new P2PReceiverEngine({
        transferId: resolved.transferId,
        receiverUid: uid,
        password: password.trim() || undefined,
        passwordSalt: resolved.passwordSalt || undefined,
        directoryHandle,
        callbacks: {
          onStatusChange: (s, d) => {
            setStatus(s);
            setStatusDetail(d || null);
          },
          onConnectionModeChange: (m) => setConnectionMode(m),
          onProgress: (m) => setProgress(m),
          onSasCode: (sas) => setSasCode(sas),
          onFileReceived: (entry) => {
            setReceivedFiles((prev) => [...prev, entry]);
          },
          onComplete: (summary) => {
            setCompletionSummary(summary);
            setStatus("completed");
          },
          onError: (err) => {
            setError(err.message);
          },
        },
      });
      p2pRef.current = p2p;
      await p2p.start();
    },
    [directoryHandle, password, urlSecret]
  );

  // Watch approval & cloud fallback transitions in Firestore once user accepts
  useEffect(() => {
    if (!session || !receiverUid || !accepted) return;
    const db = getFirebaseDb();
    let startedEngineType: TransferType | null = null;

    const unsubTx = onSnapshot(
      doc(db, "transfers", session.transferId),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        const approved: string[] = Array.isArray(d.approvedReceiverUids)
          ? d.approvedReceiverUids
          : [];
        const isApproved = approved.includes(receiverUid) || d.ownerUid === receiverUid;

        if (!isApproved) {
          setStatus("awaiting_approval");
          setStatusDetail("Waiting for the sender to approve your device...");
          return;
        }

        const remoteType = (d.transferType as TransferType) || "p2p";
        const cloudReady = Boolean(d.cloudReady);

        // Start P2P immediately upon approval, or switch to Cloud once cloudReady is true
        if (remoteType === "cloud") {
          if (cloudReady && startedEngineType !== "cloud") {
            startedEngineType = "cloud";
            p2pRef.current?.dispose();
            void startReceivingEngine(
              { ...session, files: d.files || session.files },
              receiverUid,
              "cloud"
            );
          } else if (!cloudReady) {
            setStatus("cloud_upload");
            setStatusDetail("Sender is encrypting & uploading files to Cloud Storage...");
          }
        } else if (startedEngineType === null) {
          startedEngineType = "p2p";
          void startReceivingEngine(session, receiverUid, "p2p");
        }
      }
    );

    return () => unsubTx();
  }, [accepted, receiverUid, session, startReceivingEngine]);

  async function handleLookup(overrideCode?: string) {
    const raw = (overrideCode ?? codeInput).trim();
    if (!raw) return;
    setConnecting(true);
    setError(null);

    try {
      const user = await ensureAuthenticatedUser();
      setReceiverUid(user.uid);
      const token = await getIdToken();
      const res = await fetch("/api/transfers/resolve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ code: raw }),
      });

      const body = (await res.json()) as ResolvedSession & { error?: string };
      if (!res.ok || !body.transferId) {
        throw new Error(body.error || "Invalid or expired transfer code");
      }

      setSession(body);
      setStatus(body.transferStatus);
      setConnectionMode(body.connectionMode);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not find transfer");
    } finally {
      setConnecting(false);
    }
  }

  function handleQrDetected(rawVal: string) {
    try {
      const url = new URL(rawVal);
      const parts = url.pathname.split("/").filter(Boolean);
      const codeFromUrl = parts[parts.length - 1] || "";
      if (url.hash.includes("k=")) {
        const k = new URLSearchParams(url.hash.slice(1)).get("k");
        if (k) setUrlSecret(k);
      }
      if (codeFromUrl) {
        setCodeInput(codeFromUrl);
        void handleLookup(codeFromUrl);
        return;
      }
    } catch {
      // Plain code string
    }
    setCodeInput(rawVal);
    void handleLookup(rawVal);
  }

  async function pickSaveDirectory() {
    const win = window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: "readwrite" }) => Promise<FileSystemDirectoryHandle>;
    };
    if (!win.showDirectoryPicker) return;
    try {
      const handle = await win.showDirectoryPicker({ mode: "readwrite" });
      setDirectoryHandle(handle);
    } catch {
      // User cancelled picker
    }
  }

  function resetAll() {
    p2pRef.current?.dispose();
    p2pRef.current = null;
    cloudRef.current?.cancel();
    cloudRef.current = null;
    setSession(null);
    setAccepted(false);
    setProgress(null);
    setReceivedFiles([]);
    setCompletionSummary(null);
    setSasCode(null);
    setError(null);
    setCodeInput("");
  }

  const supportsDirPicker =
    typeof window !== "undefined" &&
    "showDirectoryPicker" in window;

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

      {/* Code Entry Screen */}
      {!session && (
        <div className="surface-card p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">Receive Files</h2>
            <p className="text-sm text-[var(--text-muted)]">
              Enter the 6-digit or 10-character transfer code from the sender, or scan
              their QR code.
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleLookup();
            }}
            className="flex flex-col sm:flex-row gap-3"
          >
            <div className="flex-1">
              <label htmlFor="receive-code-input" className="visually-hidden">
                Transfer code
              </label>
              <input
                id="receive-code-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder="Enter code (e.g. 482910)"
                className="w-full min-h-13 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 font-mono text-xl sm:text-2xl tracking-[0.2em] text-center sm:text-left"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="min-h-13 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium inline-flex items-center gap-2 cursor-pointer hover:opacity-90"
              >
                <QrCode className="w-5 h-5" aria-hidden="true" />
                <span className="sm:hidden lg:inline">Scan QR</span>
              </button>

              <button
                type="submit"
                disabled={connecting || !codeInput.trim()}
                className="min-h-13 rounded-2xl bg-[var(--accent)] text-[var(--accent-fg)] px-6 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer hover:opacity-95 disabled:opacity-50"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                {connecting ? "Connecting..." : "Connect"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Receiver Preview & Accept/Reject Controls */}
      {session && !accepted && (
        <div className="surface-card p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="text-xs uppercase tracking-wider text-[var(--text-muted)]">
                Incoming Transfer Ready
              </div>
              <h2 className="text-lg font-semibold mt-0.5">
                From {session.ownerDisplayName}
              </h2>
              <p className="text-sm text-[var(--text-muted)]">
                {session.totalFiles} {session.totalFiles === 1 ? "file" : "files"} •{" "}
                {formatBytes(session.totalSize)} •{" "}
                {session.transferType === "cloud" ? "Encrypted Cloud" : "Direct P2P / TURN"}
              </p>
            </div>
          </div>

          <ul className="max-h-56 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)]">
            {session.files.map((f) => (
              <li
                key={f.fileId}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm bg-[var(--bg-canvas)]"
              >
                <span className="truncate font-medium">{f.relativePath}</span>
                <span className="font-mono text-xs text-[var(--text-muted)] shrink-0">
                  {formatBytes(f.size)}
                </span>
              </li>
            ))}
          </ul>

          {session.passwordProtected && (
            <div>
              <label
                htmlFor="recv-password"
                className="block text-xs font-medium mb-1 flex items-center gap-1"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                Transfer Password Required
              </label>
              <input
                id="recv-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter sender password to unlock decryption key"
                className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-sm"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {supportsDirPicker && (
              <button
                type="button"
                onClick={() => void pickSaveDirectory()}
                className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
                {directoryHandle
                  ? `Saving to: ${directoryHandle.name}`
                  : "Choose Destination Folder (Recommended for Large Folders)"}
              </button>
            )}

            <div className="flex items-center gap-2.5 ml-auto">
              <button
                type="button"
                onClick={resetAll}
                className="min-h-11 rounded-xl border border-red-500/30 bg-red-500/10 text-[var(--danger)] px-4 text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <XCircle className="w-4 h-4" aria-hidden="true" />
                Reject
              </button>
              <button
                type="button"
                disabled={session.passwordProtected && !password.trim()}
                onClick={() => setAccepted(true)}
                className="min-h-11 rounded-xl bg-[var(--success)] text-white px-5 text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                Accept & Receive
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Active Receive Transfer & Completion */}
      {session && accepted && (
        <TransferProgressCard
          role="receiver"
          status={status}
          statusDetail={statusDetail}
          connectionMode={connectionMode}
          peerLabel={session.ownerDisplayName}
          sasCode={sasCode}
          progress={progress}
          totalBytes={session.totalSize}
          totalFiles={session.totalFiles}
          receivedFiles={receivedFiles}
          completionSummary={completionSummary}
          onPause={() => {
            p2pRef.current?.pause();
            cloudRef.current?.pause();
          }}
          onResume={() => {
            p2pRef.current?.resume();
            cloudRef.current?.resume();
          }}
          onCancel={() => {
            p2pRef.current?.cancel();
            cloudRef.current?.cancel();
            resetAll();
          }}
          onReset={resetAll}
        />
      )}

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={handleQrDetected}
      />
    </div>
  );
}
