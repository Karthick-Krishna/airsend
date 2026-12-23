"use client";

import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cloud,
  Download,
  FolderCheck,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Wifi,
  XCircle,
} from "lucide-react";
import {
  TRANSFER_STATUS_LABELS,
  type ConnectionMode,
  type TransferFileMeta,
  type TransferProgressMetrics,
  type TransferStatus,
} from "@/types/transfer";
import {
  buildStreamingZipDownload,
  formatBytes,
  formatDuration,
  formatSpeed,
  triggerBrowserDownload,
} from "@/lib/transfer/fileUtils";

export interface ReceivedFileResult {
  fileIndex: number;
  meta: TransferFileMeta;
  file?: File;
  savedToDiskPath?: string;
  sha256Verified: boolean;
}

interface TransferProgressCardProps {
  role: "sender" | "receiver";
  status: TransferStatus;
  statusDetail?: string | null;
  connectionMode: ConnectionMode;
  peerLabel: string;
  sasCode?: string | null;
  progress: TransferProgressMetrics | null;
  totalBytes: number;
  totalFiles: number;
  receivedFiles?: ReceivedFileResult[];
  completionSummary?: {
    totalBytes: number;
    durationSeconds: number;
    averageSpeedBps: number;
    connectionMode: ConnectionMode;
  } | null;
  canFallbackToCloud?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onCancel?: () => void;
  onSwitchToCloud?: () => void;
  onReset?: () => void;
}

function getConnectionBadge(mode: ConnectionMode): {
  label: string;
  tone: string;
} {
  switch (mode) {
    case "p2p_host":
      return { label: "Direct P2P (Local / Host)", tone: "text-[var(--success)]" };
    case "p2p_srflx":
      return { label: "Direct P2P (NAT / STUN)", tone: "text-[var(--success)]" };
    case "p2p_prflx":
      return { label: "Direct P2P (Peer-Reflexive)", tone: "text-[var(--success)]" };
    case "turn_udp":
      return { label: "TURN Relay (UDP)", tone: "text-[var(--warning)]" };
    case "turn_tcp":
      return { label: "TURN Relay (TCP)", tone: "text-[var(--warning)]" };
    case "turn_tls":
      return { label: "TURN Relay (TLS 443)", tone: "text-[var(--warning)]" };
    case "cloud_storage":
      return { label: "Encrypted Cloud Storage", tone: "text-[var(--accent)]" };
    default:
      return { label: "Negotiating Route...", tone: "text-[var(--text-muted)]" };
  }
}

export function TransferProgressCard({
  role,
  status,
  statusDetail,
  connectionMode,
  peerLabel,
  sasCode,
  progress,
  totalBytes,
  totalFiles,
  receivedFiles = [],
  completionSummary,
  canFallbackToCloud,
  onPause,
  onResume,
  onCancel,
  onSwitchToCloud,
  onReset,
}: TransferProgressCardProps) {
  const badge = getConnectionBadge(connectionMode);
  const pct = progress ? Math.min(100, progress.percentage) : status === "completed" ? 100 : 0;
  const isIndeterminate =
    status === "initializing" ||
    status === "connecting" ||
    status === "reconnecting" ||
    status === "verifying";

  const isTerminal =
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "expired";

  return (
    <section
      aria-label="Active transfer progress"
      className="surface-card p-6 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-3 py-1 text-xs font-semibold">
              {status === "completed" ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" aria-hidden="true" />
              ) : status === "failed" || status === "cancelled" ? (
                <XCircle className="w-3.5 h-3.5 text-[var(--danger)]" aria-hidden="true" />
              ) : (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" aria-hidden="true" />
              )}
              {TRANSFER_STATUS_LABELS[status]}
            </span>

            <span className={`inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium ${badge.tone}`}>
              {connectionMode === "cloud_storage" ? (
                <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Wifi className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {badge.label}
            </span>
          </div>

          <div className="text-sm text-[var(--text-muted)]">
            {role === "sender" ? "Sending to" : "Receiving from"}{" "}
            <span className="font-medium text-[var(--text-primary)]">{peerLabel}</span>{" "}
            • {totalFiles} {totalFiles === 1 ? "file" : "files"} ({formatBytes(totalBytes)})
          </div>
          {statusDetail && (
            <p className="text-xs text-[var(--text-muted)]">{statusDetail}</p>
          )}
        </div>

        {sasCode && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-right">
            <div className="text-[11px] text-[var(--text-muted)] flex items-center justify-end gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)]" aria-hidden="true" />
              E2EE Verify Code
            </div>
            <div className="font-mono text-sm font-bold tracking-widest">
              {sasCode}
            </div>
          </div>
        )}
      </div>

      {/* Progress Bar */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium truncate max-w-[70%]">
            {status === "completed"
              ? "All files verified (SHA-256)"
              : progress?.currentFileName || "Preparing encrypted stream..."}
          </span>
          <span className="font-mono font-semibold">{pct.toFixed(1)}%</span>
        </div>

        <progress
          className="airsend-progress"
          aria-label="File transfer completion progress"
          max={100}
          value={isIndeterminate && !progress ? undefined : pct}
        />
      </div>

      {/* Real-time Telemetry Grid */}
      {progress && status !== "completed" && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="surface-elevated p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Current Speed</div>
            <div className="font-mono text-sm font-semibold mt-0.5">
              {formatSpeed(progress.currentSpeedBps)}
            </div>
          </div>
          <div className="surface-elevated p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Average Speed</div>
            <div className="font-mono text-sm font-semibold mt-0.5">
              {formatSpeed(progress.averageSpeedBps)}
            </div>
          </div>
          <div className="surface-elevated p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Transferred</div>
            <div className="font-mono text-sm font-semibold mt-0.5">
              {formatBytes(progress.bytesTransferred)}
            </div>
          </div>
          <div className="surface-elevated p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Remaining</div>
            <div className="font-mono text-sm font-semibold mt-0.5">
              {formatBytes(progress.remainingBytes)}
            </div>
          </div>
          <div className="surface-elevated p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Est. Time Left</div>
            <div className="font-mono text-sm font-semibold mt-0.5">
              {formatDuration(progress.estimatedSecondsRemaining)}
            </div>
          </div>
          <div className="surface-elevated p-3">
            <div className="text-[11px] text-[var(--text-muted)]">
              {progress.rttMs !== null ? "RTT / Chunk" : "Chunk Size"}
            </div>
            <div className="font-mono text-sm font-semibold mt-0.5">
              {progress.rttMs !== null
                ? `${progress.rttMs}ms / ${Math.round(progress.currentChunkSize / 1024)}K`
                : `${Math.round(progress.currentChunkSize / 1024)} KiB`}
            </div>
          </div>
        </div>
      )}

      {/* Controls during active transfer */}
      {!isTerminal && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-xs text-[var(--text-muted)]">
            Keep this browser tab open during transfer.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {status === "paused" ? (
              <button
                type="button"
                onClick={onResume}
                className="min-h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-4 text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-4 h-4" aria-hidden="true" />
                Resume
              </button>
            ) : (
              onPause && (
                <button
                  type="button"
                  onClick={onPause}
                  className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Pause className="w-4 h-4" aria-hidden="true" />
                  Pause
                </button>
              )
            )}
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="min-h-10 rounded-xl border border-red-500/30 bg-red-500/10 text-[var(--danger)] px-4 text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <XCircle className="w-4 h-4" aria-hidden="true" />
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {/* Error + Cloud Fallback Action */}
      {status === "failed" && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-[var(--warning)] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-sm">
              <div className="font-semibold">Transfer Interrupted</div>
              <div className="text-xs text-[var(--text-muted)]">
                {statusDetail || "Direct & relay connectivity could not be maintained."}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canFallbackToCloud && onSwitchToCloud && (
              <button
                type="button"
                onClick={onSwitchToCloud}
                className="min-h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-4 text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Cloud className="w-4 h-4" aria-hidden="true" />
                Switch to Encrypted Cloud Fallback
              </button>
            )}
            {onReset && (
              <button
                type="button"
                onClick={onReset}
                className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 text-sm font-medium cursor-pointer"
              >
                Start Over
              </button>
            )}
          </div>
        </div>
      )}

      {/* Completion Screen */}
      {status === "completed" && (
        <div className="space-y-4 pt-2 border-t border-[var(--border-subtle)]">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="surface-elevated p-3">
              <div className="text-[11px] text-[var(--text-muted)]">Total Size</div>
              <div className="font-mono text-sm font-semibold">
                {formatBytes(completionSummary?.totalBytes ?? totalBytes)}
              </div>
            </div>
            <div className="surface-elevated p-3">
              <div className="text-[11px] text-[var(--text-muted)]">Duration</div>
              <div className="font-mono text-sm font-semibold">
                {formatDuration(completionSummary?.durationSeconds ?? 0)}
              </div>
            </div>
            <div className="surface-elevated p-3">
              <div className="text-[11px] text-[var(--text-muted)]">Average Speed</div>
              <div className="font-mono text-sm font-semibold">
                {formatSpeed(completionSummary?.averageSpeedBps ?? 0)}
              </div>
            </div>
            <div className="surface-elevated p-3">
              <div className="text-[11px] text-[var(--text-muted)]">Integrity</div>
              <div className="text-sm font-semibold text-[var(--success)] flex items-center gap-1">
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                SHA-256 Verified
              </div>
            </div>
          </div>

          {role === "receiver" && receivedFiles.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Received & Verified Files</h3>
                {receivedFiles.filter((r) => Boolean(r.file)).length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const items = receivedFiles
                        .filter((r): r is ReceivedFileResult & { file: File } => Boolean(r.file))
                        .map((r) => ({
                          relativePath: r.meta.relativePath,
                          file: r.file,
                        }));
                      void buildStreamingZipDownload(items);
                    }}
                    className="min-h-9 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-3.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                    Download All as ZIP
                  </button>
                )}
              </div>

              <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] overflow-hidden">
                {receivedFiles.map((item) => (
                  <li
                    key={item.meta.fileId}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--bg-canvas)] text-sm"
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{item.meta.relativePath}</div>
                      <div className="text-xs text-[var(--text-muted)] font-mono">
                        {formatBytes(item.meta.size)}
                        {item.meta.sha256 ? ` • sha256:${item.meta.sha256.slice(0, 12)}…` : ""}
                      </div>
                    </div>
                    {item.savedToDiskPath ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--success)]">
                        <FolderCheck className="w-4 h-4" aria-hidden="true" />
                        Saved to chosen folder
                      </span>
                    ) : item.file ? (
                      <button
                        type="button"
                        onClick={() => triggerBrowserDownload(item.file!, item.meta.name)}
                        className="min-h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90"
                      >
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                        Save File
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="min-h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-5 text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Transfer Again
            </button>
          )}
        </div>
      )}
    </section>
  );
}
