"use client";

import { useEffect, useState } from "react";
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type Timestamp,
} from "firebase/firestore";
import { ArrowDownLeft, ArrowUpRight, Clock, Trash2 } from "lucide-react";
import { getFirebaseDb, isFirebaseConfigured } from "@/lib/firebase/client";
import { getIdToken } from "@/lib/auth/authService";
import { formatBytes, formatSpeed } from "@/lib/transfer/fileUtils";
import {
  TRANSFER_STATUS_LABELS,
  type TransferStatus,
} from "@/types/transfer";

interface HistoryItem {
  transferId: string;
  direction: "sent" | "received";
  totalFiles: number;
  totalSize: number;
  transferType: string;
  transferStatus: TransferStatus;
  connectionMode: string;
  createdAtMs: number;
  averageSpeedBps?: number;
}

function toMs(val: unknown): number {
  if (typeof val === "number") return val;
  if (val && typeof (val as Timestamp).toMillis === "function") {
    return (val as Timestamp).toMillis();
  }
  return Date.now();
}

export function TransferHistoryPanel({ userUid }: { userUid?: string }) {
  const [sent, setSent] = useState<HistoryItem[]>([]);
  const [received, setReceived] = useState<HistoryItem[]>([]);

  useEffect(() => {
    if (!userUid || !isFirebaseConfigured()) {
      setSent([]);
      setReceived([]);
      return;
    }

    const db = getFirebaseDb();
    const sentQ = query(
      collection(db, "transfers"),
      where("ownerUid", "==", userUid),
      orderBy("createdAt", "desc"),
      limit(15)
    );
    const recvQ = query(
      collection(db, "transfers"),
      where("authorizedReceiverUids", "array-contains", userUid),
      orderBy("createdAt", "desc"),
      limit(15)
    );

    const unsubSent = onSnapshot(
      sentQ,
      (snap) => {
        setSent(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              transferId: d.id,
              direction: "sent",
              totalFiles: Number(data.totalFiles || 0),
              totalSize: Number(data.totalSize || 0),
              transferType: String(data.transferType || "p2p"),
              transferStatus: (data.transferStatus as TransferStatus) || "initializing",
              connectionMode: String(data.connectionMode || "pending"),
              createdAtMs: toMs(data.createdAt),
              averageSpeedBps:
                typeof data.averageSpeedBps === "number"
                  ? data.averageSpeedBps
                  : undefined,
            };
          })
        );
      },
      () => {}
    );

    const unsubRecv = onSnapshot(
      recvQ,
      (snap) => {
        setReceived(
          snap.docs
            .filter((d) => d.data().ownerUid !== userUid)
            .map((d) => {
              const data = d.data();
              return {
                transferId: d.id,
                direction: "received",
                totalFiles: Number(data.totalFiles || 0),
                totalSize: Number(data.totalSize || 0),
                transferType: String(data.transferType || "p2p"),
                transferStatus: (data.transferStatus as TransferStatus) || "initializing",
                connectionMode: String(data.connectionMode || "pending"),
                createdAtMs: toMs(data.createdAt),
                averageSpeedBps:
                  typeof data.averageSpeedBps === "number"
                    ? data.averageSpeedBps
                    : undefined,
              };
            })
        );
      },
      () => {}
    );

    return () => {
      unsubSent();
      unsubRecv();
    };
  }, [userUid]);

  const combined = [...sent, ...received].sort(
    (a, b) => b.createdAtMs - a.createdAtMs
  );

  async function handleRevoke(transferId: string) {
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

  return (
    <section className="surface-card p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Clock className="w-5 h-5 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="text-base font-semibold">Recent & Active Transfers</h2>
        </div>
        <span className="text-xs text-[var(--text-muted)]">
          {combined.length} {combined.length === 1 ? "session" : "sessions"}
        </span>
      </div>

      {!userUid ? (
        <p className="text-sm text-[var(--text-muted)] py-4">
          Sign in or start a guest transfer to see live session history.
        </p>
      ) : combined.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)] py-4">
          No transfers yet. Drop files above to create a secure transfer code, or enter a
          code to receive.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {combined.slice(0, 12).map((item) => {
            const isActive =
              item.transferStatus !== "completed" &&
              item.transferStatus !== "failed" &&
              item.transferStatus !== "expired" &&
              item.transferStatus !== "cancelled";
            return (
              <li
                key={`${item.direction}-${item.transferId}`}
                className="py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="p-2 rounded-xl bg-[var(--bg-elevated)] shrink-0">
                    {item.direction === "sent" ? (
                      <ArrowUpRight className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
                    ) : (
                      <ArrowDownLeft className="w-4 h-4 text-[var(--success)]" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-medium">
                      {item.direction === "sent" ? "Sent" : "Received"}{" "}
                      {item.totalFiles} {item.totalFiles === 1 ? "file" : "files"} (
                      {formatBytes(item.totalSize)})
                    </div>
                    <div className="text-xs text-[var(--text-muted)]">
                      {TRANSFER_STATUS_LABELS[item.transferStatus]} •{" "}
                      {item.transferType.toUpperCase()}
                      {item.averageSpeedBps
                        ? ` • ${formatSpeed(item.averageSpeedBps)}`
                        : ""}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-[var(--text-muted)]">
                    {new Date(item.createdAtMs).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  {isActive && item.direction === "sent" && (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(item.transferId)}
                      aria-label={`Revoke transfer ${item.transferId}`}
                      className="min-w-9 min-h-9 inline-flex items-center justify-center rounded-lg border border-[var(--border-subtle)] hover:bg-red-500/10 text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
