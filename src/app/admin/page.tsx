"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  HardDrive,
  RefreshCw,
  Shield,
  Trash2,
  Users,
} from "lucide-react";
import type { User } from "firebase/auth";
import { getIdToken, subscribeAuthState } from "@/lib/auth/authService";
import { formatBytes, formatSpeed } from "@/lib/transfer/fileUtils";
import { DEFAULT_SYSTEM_LIMITS, type SystemLimitsConfig } from "@/types/transfer";

interface AdminDashboardPayload {
  metrics: {
    totalUsers: number;
    activeTransfers: number;
    completedTransfers: number;
    failedTransfers: number;
    expiredTransfers: number;
    totalFilesTransferred: number;
    totalDataTransferredBytes: number;
    cloudStorageUsageBytes: number;
    turnRelayTransfers: number;
    cloudTransfers: number;
    averageTransferSpeedBps: number;
    transferSuccessRate: number;
  };
  abuseAlerts: Array<{
    scope: string;
    count: number;
    windowStart: number;
  }>;
  users: Array<{
    uid: string;
    displayName: string;
    accountStatus: string;
    role: string;
    storageUsage: number;
    transferCount: number;
  }>;
  limits: SystemLimitsConfig;
  systemHealth: {
    firestoreConnected: boolean;
    turnConfigured: boolean;
    timestamp: number;
  };
}

export default function AdminDashboardPage() {
  const [user, setUser] = useState<User | null>(null);
  const [data, setData] = useState<AdminDashboardPayload | null>(null);
  const [limitsForm, setLimitsForm] = useState<SystemLimitsConfig>(DEFAULT_SYSTEM_LIMITS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    return subscribeAuthState(setUser);
  }, []);

  const loadStats = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      const res = await fetch("/api/admin/stats", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await res.json()) as AdminDashboardPayload & { error?: string };
      if (!res.ok) {
        throw new Error(body.error || "Failed to load admin metrics");
      }
      setData(body);
      setLimitsForm(body.limits);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Access denied");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) void loadStats();
    else setLoading(false);
  }, [user, loadStats]);

  async function saveLimits(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const token = await getIdToken();
      const res = await fetch("/api/admin/stats", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "update_limits",
          limits: limitsForm,
        }),
      });
      if (!res.ok) throw new Error("Failed to save system limits");
      setMessage("System quotas and transfer limits updated.");
      await loadStats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function toggleUserStatus(uid: string, current: string) {
    const next = current === "suspended" ? "active" : "suspended";
    try {
      const token = await getIdToken();
      await fetch("/api/admin/stats", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "update_user_status",
          targetUid: uid,
          accountStatus: next,
        }),
      });
      await loadStats();
    } catch {
      // ignore
    }
  }

  async function runCleanupNow() {
    setMessage(null);
    try {
      const token = await getIdToken();
      const res = await fetch("/api/cron/cleanup", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await res.json()) as {
        expiredCount?: number;
        deletedStorageObjects?: number;
      };
      setMessage(
        `Cleanup complete: ${body.expiredCount || 0} expired sessions, ${
          body.deletedStorageObjects || 0
        } storage objects removed.`
      );
      await loadStats();
    } catch {
      setError("Cleanup execution failed");
    }
  }

  return (
    <main className="mx-auto max-w-6xl px-4 sm:px-6 py-8 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="min-w-10 min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] inline-flex items-center justify-center hover:opacity-90"
            aria-label="Back to AirSend dashboard"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </Link>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Shield className="w-5 h-5 text-[var(--accent)]" aria-hidden="true" />
              AirSend Admin Console
            </h1>
            <p className="text-xs text-[var(--text-muted)]">
              Aggregated platform telemetry, quotas, and abuse controls (zero plaintext
              or key exposure).
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void runCleanupNow()}
            className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-4 h-4 text-[var(--warning)]" aria-hidden="true" />
            Run Expiry Cleanup
          </button>
          <button
            type="button"
            onClick={() => void loadStats()}
            className="min-h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-4 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      {message && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-[var(--success)]"
        >
          {message}
        </div>
      )}

      {loading && <p className="text-sm text-[var(--text-muted)]">Loading telemetry...</p>}

      {data && (
        <>
          {/* KPI Grid */}
          <section aria-label="Platform metrics" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
            <div className="surface-card p-4">
              <div className="text-xs text-[var(--text-muted)]">Registered Users</div>
              <div className="text-xl font-bold font-mono mt-1">{data.metrics.totalUsers}</div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-[var(--text-muted)]">Active / Completed</div>
              <div className="text-xl font-bold font-mono mt-1">
                {data.metrics.activeTransfers} / {data.metrics.completedTransfers}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-[var(--text-muted)]">Failed / Expired</div>
              <div className="text-xl font-bold font-mono mt-1">
                {data.metrics.failedTransfers} / {data.metrics.expiredTransfers}
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-[var(--text-muted)]">Data Transferred</div>
              <div className="text-xl font-bold font-mono mt-1">
                {formatBytes(data.metrics.totalDataTransferredBytes)}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {data.metrics.totalFilesTransferred} files
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-[var(--text-muted)]">Cloud Storage / TURN</div>
              <div className="text-xl font-bold font-mono mt-1">
                {formatBytes(data.metrics.cloudStorageUsageBytes)}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {data.metrics.turnRelayTransfers} TURN relayed
              </div>
            </div>
            <div className="surface-card p-4">
              <div className="text-xs text-[var(--text-muted)]">Avg Speed / Success</div>
              <div className="text-xl font-bold font-mono mt-1">
                {formatSpeed(data.metrics.averageTransferSpeedBps)}
              </div>
              <div className="text-[11px] text-[var(--success)]">
                {data.metrics.transferSuccessRate.toFixed(1)}% success rate
              </div>
            </div>
          </section>

          {/* System Health & Abuse Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="surface-card p-6 space-y-3">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Activity className="w-4 h-4 text-[var(--success)]" aria-hidden="true" />
                System Health & Services
              </h2>
              <ul className="space-y-2 text-sm">
                <li className="flex justify-between surface-elevated px-3.5 py-2.5">
                  <span>Firestore & Auth</span>
                  <span className="font-semibold text-[var(--success)]">Connected</span>
                </li>
                <li className="flex justify-between surface-elevated px-3.5 py-2.5">
                  <span>TURN Relay Credentials</span>
                  <span
                    className={`font-semibold ${
                      data.systemHealth.turnConfigured
                        ? "text-[var(--success)]"
                        : "text-[var(--warning)]"
                    }`}
                  >
                    {data.systemHealth.turnConfigured
                      ? "Configured (UDP/TCP/TLS)"
                      : "STUN-only (Configure TURN_URLS)"}
                  </span>
                </li>
              </ul>
            </section>

            <section className="surface-card p-6 space-y-3">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[var(--warning)]" aria-hidden="true" />
                Abuse & Rate-Limit Signals
              </h2>
              {data.abuseAlerts.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                  No elevated rate-limit triggers detected in the active window.
                </p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {data.abuseAlerts.map((a, idx) => (
                    <li
                      key={idx}
                      className="surface-elevated px-3.5 py-2.5 flex justify-between"
                    >
                      <span className="font-mono">{a.scope}</span>
                      <span className="font-semibold text-[var(--warning)]">
                        {a.count} requests
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Quotas & Limits Form */}
          <form onSubmit={saveLimits} className="surface-card p-6 space-y-4">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
              Storage Quotas & Transfer Limits
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-sm">
              <div>
                <label htmlFor="lim-guest-mb" className="block text-xs font-medium mb-1">
                  Guest Max File (MiB)
                </label>
                <input
                  id="lim-guest-mb"
                  type="number"
                  min={1}
                  value={Math.round(limitsForm.maxFileSizeBytesGuest / (1024 * 1024))}
                  onChange={(e) =>
                    setLimitsForm((p) => ({
                      ...p,
                      maxFileSizeBytesGuest: Number(e.target.value) * 1024 * 1024,
                    }))
                  }
                  className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3"
                />
              </div>
              <div>
                <label htmlFor="lim-cloud-gb" className="block text-xs font-medium mb-1">
                  User Cloud Quota (GiB)
                </label>
                <input
                  id="lim-cloud-gb"
                  type="number"
                  min={1}
                  value={Math.round(
                    limitsForm.maxCloudStoragePerUserBytes / (1024 * 1024 * 1024)
                  )}
                  onChange={(e) =>
                    setLimitsForm((p) => ({
                      ...p,
                      maxCloudStoragePerUserBytes:
                        Number(e.target.value) * 1024 * 1024 * 1024,
                    }))
                  }
                  className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3"
                />
              </div>
              <div>
                <label htmlFor="lim-expiry" className="block text-xs font-medium mb-1">
                  Default Expiry (Minutes)
                </label>
                <input
                  id="lim-expiry"
                  type="number"
                  min={5}
                  value={limitsForm.defaultExpiryMinutes}
                  onChange={(e) =>
                    setLimitsForm((p) => ({
                      ...p,
                      defaultExpiryMinutes: Number(e.target.value),
                    }))
                  }
                  className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3"
                />
              </div>
              <div>
                <label htmlFor="lim-attempts" className="block text-xs font-medium mb-1">
                  Code Verify Attempts
                </label>
                <input
                  id="lim-attempts"
                  type="number"
                  min={3}
                  value={limitsForm.maxCodeVerificationAttempts}
                  onChange={(e) =>
                    setLimitsForm((p) => ({
                      ...p,
                      maxCodeVerificationAttempts: Number(e.target.value),
                    }))
                  }
                  className="w-full min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={limitsForm.allowAnonymousGuests}
                  onChange={(e) =>
                    setLimitsForm((p) => ({
                      ...p,
                      allowAnonymousGuests: e.target.checked,
                    }))
                  }
                />
                Allow anonymous guest transfers (with reduced quotas)
              </label>
              <button
                type="submit"
                disabled={saving}
                className="min-h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-5 text-sm font-semibold cursor-pointer"
              >
                {saving ? "Saving..." : "Save Policy Limits"}
              </button>
            </div>
          </form>

          {/* User Management Table */}
          <section className="surface-card p-6 space-y-4 overflow-x-auto">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Users className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
              User Management
            </h2>
            <table className="w-full text-left text-sm border-collapse">
              <caption className="visually-hidden">
                Registered users, storage usage, and account status
              </caption>
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
                  <th scope="col" className="py-2.5 pr-4">User</th>
                  <th scope="col" className="py-2.5 pr-4">Role</th>
                  <th scope="col" className="py-2.5 pr-4">Transfers</th>
                  <th scope="col" className="py-2.5 pr-4">Cloud Used</th>
                  <th scope="col" className="py-2.5 pr-4">Status</th>
                  <th scope="col" className="py-2.5">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {data.users.map((u) => (
                  <tr key={u.uid}>
                    <td className="py-2.5 pr-4 font-medium">
                      {u.displayName}
                      <span className="block text-[11px] font-mono text-[var(--text-muted)]">
                        {u.uid.slice(0, 14)}…
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 capitalize">{u.role}</td>
                    <td className="py-2.5 pr-4 font-mono">{u.transferCount}</td>
                    <td className="py-2.5 pr-4 font-mono">{formatBytes(u.storageUsage)}</td>
                    <td className="py-2.5 pr-4 capitalize">{u.accountStatus}</td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        onClick={() => void toggleUserStatus(u.uid, u.accountStatus)}
                        className="min-h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-medium cursor-pointer"
                      >
                        {u.accountStatus === "suspended" ? "Activate" : "Suspend"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </main>
  );
}
