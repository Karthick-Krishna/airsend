"use client";

import { useEffect, useState } from "react";
import { Download, Globe, Lock, Send, ShieldCheck, Wifi, WifiOff, Zap } from "lucide-react";
import type { User } from "firebase/auth";
import { subscribeAuthState } from "@/lib/auth/authService";
import { getFirebaseAnalyticsClient, isFirebaseConfigured } from "@/lib/firebase/client";
import { AuthDialog } from "@/components/AuthDialog";
import { Navbar } from "@/components/Navbar";
import { ReceivePanel } from "@/components/ReceivePanel";
import { SendPanel } from "@/components/SendPanel";
import { SettingsDialog } from "@/components/SettingsDialog";
import { TransferHistoryPanel } from "@/components/TransferHistoryPanel";

interface DashboardClientProps {
  initialTab?: "send" | "receive";
  initialCode?: string;
}

export function DashboardClient({
  initialTab = "send",
  initialCode = "",
}: DashboardClientProps) {
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [tab, setTab] = useState<"send" | "receive">(initialTab);
  const [adminConfigured, setAdminConfigured] = useState<boolean | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [netInfo, setNetInfo] = useState<string>("Ready");

  useEffect(() => {
    void getFirebaseAnalyticsClient();
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: { capabilities?: { firebaseAdminConfigured?: boolean } }) => {
        setAdminConfigured(Boolean(d.capabilities?.firebaseAdminConfigured));
      })
      .catch(() => {});
    const unsub = subscribeAuthState(async (u) => {
      setUser(u);
      if (u) {
        const res = await u.getIdTokenResult().catch(() => null);
        setIsAdmin(res?.claims?.admin === true);
      } else {
        setIsAdmin(false);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    setOnline(navigator.onLine);
    const updateNet = () => {
      setOnline(navigator.onLine);
      const conn = (navigator as unknown as {
        connection?: { effectiveType?: string; downlink?: number };
      }).connection;
      if (!navigator.onLine) {
        setNetInfo("Offline");
      } else if (conn?.effectiveType) {
        setNetInfo(
          `${conn.effectiveType.toUpperCase()}${
            conn.downlink ? ` • ~${conn.downlink} Mbps` : ""
          }`
        );
      } else {
        setNetInfo("Online");
      }
    };
    updateNet();
    window.addEventListener("online", updateNet);
    window.addEventListener("offline", updateNet);
    return () => {
      window.removeEventListener("online", updateNet);
      window.removeEventListener("offline", updateNet);
    };
  }, []);

  const configured = isFirebaseConfigured();

  return (
    <>
      <Navbar
        user={user}
        isAdmin={isAdmin}
        onOpenAuth={() => setAuthOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main id="main-content" tabIndex={-1} className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-8 space-y-8">
        {/* Hero & Network Status */}
        <section className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Direct Global File Transfer
            </h1>
            <p className="text-sm text-[var(--text-muted)] mt-1">
              Zero-server-plaintext AES-256-GCM streaming across WebRTC P2P, TURN
              relay, and resumable Cloud Storage.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="surface-elevated px-3 py-1.5 inline-flex items-center gap-1.5 font-medium">
              {online ? (
                <Wifi className="w-3.5 h-3.5 text-[var(--success)]" aria-hidden="true" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 text-[var(--danger)]" aria-hidden="true" />
              )}
              Network: {netInfo}
            </span>
            <span className="surface-elevated px-3 py-1.5 inline-flex items-center gap-1.5 font-medium">
              <Lock className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
              AES-256-GCM + SHA-256
            </span>
          </div>
        </section>

        {!configured && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-[var(--warning)]"
          >
            Firebase client environment variables are not configured yet. Add your
            Firebase & TURN credentials to <code>.env.local</code> (see{" "}
            <code>.env.example</code> and <code>README.md</code>) to enable live
            signaling and transfers.
          </div>
        )}

        {configured && adminConfigured === false && (
          <div
            role="alert"
            className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-[var(--warning)]"
          >
            Firebase Web SDK is connected to <code>coralgenz</code>, but server-side{" "}
            <code>FIREBASE_ADMIN_CLIENT_EMAIL</code> and{" "}
            <code>FIREBASE_ADMIN_PRIVATE_KEY</code> are still empty in{" "}
            <code>.env.local</code>. Add a service account key from Firebase Console
            (Project Settings &rarr; Service accounts) so API routes can create &amp;
            verify transfer codes.
          </div>
        )}

        {notice && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-[var(--success)]"
          >
            {notice}
          </div>
        )}

        {/* Mode Switcher Tabs */}
        <div
          role="tablist"
          aria-label="Transfer direction"
          className="inline-flex rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 gap-1"
        >
          <button
            type="button"
            role="tab"
            id="tab-send"
            aria-selected={tab === "send"}
            aria-controls="panel-send"
            onClick={() => setTab("send")}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") setTab("receive");
            }}
            className={`min-h-11 rounded-xl px-5 text-sm font-semibold inline-flex items-center gap-2 transition cursor-pointer ${
              tab === "send"
                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            Send Files
          </button>

          <button
            type="button"
            role="tab"
            id="tab-receive"
            aria-selected={tab === "receive"}
            aria-controls="panel-receive"
            onClick={() => setTab("receive")}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") setTab("send");
            }}
            className={`min-h-11 rounded-xl px-5 text-sm font-semibold inline-flex items-center gap-2 transition cursor-pointer ${
              tab === "receive"
                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Receive Files
          </button>
        </div>

        {/* Active Panel */}
        {tab === "send" ? (
          <div id="panel-send" role="tabpanel" aria-labelledby="tab-send">
            <SendPanel onStatusNotice={setNotice} />
          </div>
        ) : (
          <div id="panel-receive" role="tabpanel" aria-labelledby="tab-receive">
            <ReceivePanel initialCode={initialCode} />
          </div>
        )}

        {/* Architecture Capability Strip */}
        <section aria-label="Platform capabilities" className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="surface-card p-5 space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Zap className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
              Adaptive P2P Engine
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              Ordered WebRTC DataChannels with dynamic 32–256 KiB chunk sizing,
              backpressure drainage, and OPFS disk streaming.
            </p>
          </div>
          <div className="surface-card p-5 space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Globe className="w-4 h-4 text-[var(--warning)]" aria-hidden="true" />
              Global NAT & TURN Relay
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              Automatic ICE restart & Coturn UDP/TCP/TLS-443 fallback with ephemeral
              HMAC credentials across CGNAT & firewalls.
            </p>
          </div>
          <div className="surface-card p-5 space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="w-4 h-4 text-[var(--success)]" aria-hidden="true" />
              Verified E2E Security
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              ECDH P-256 key agreement, per-chunk AES-256-GCM encryption, and full
              streaming SHA-256 integrity checks.
            </p>
          </div>
        </section>

        {/* Transfer History */}
        <TransferHistoryPanel userUid={user?.uid} />
      </main>

      <footer className="border-t border-[var(--border-subtle)] py-6 text-center text-xs text-[var(--text-muted)]">
        AirSend Global Transfer Platform • Direct WebRTC P2P, TURN Relay & Encrypted
        Cloud Storage
      </footer>

      <AuthDialog open={authOpen} onClose={() => setAuthOpen(false)} />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        userUid={user?.uid}
      />
    </>
  );
}
