"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import {
  registerWithEmail,
  signInAsGuest,
  signInWithEmail,
  signInWithGoogle,
} from "@/lib/auth/authService";

interface AuthDialogProps {
  open: boolean;
  onClose: () => void;
}

export function AuthDialog({ open, onClose }: AuthDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [mode, setMode] = useState<"signin" | "register">("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  async function handleGoogle() {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "register") {
        await registerWithEmail(email, password, displayName);
      } else {
        await signInWithEmail(email, password);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleGuest() {
    setBusy(true);
    setError(null);
    try {
      await signInAsGuest();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Guest sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-500/10 text-[var(--accent)]">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 id={titleId} className="text-lg font-semibold">
                {mode === "signin" ? "Sign in to AirSend" : "Create AirSend account"}
              </h1>
              <p className="text-xs text-[var(--text-muted)]">
                Unlock higher transfer limits, cloud quotas, and transfer history.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign-in dialog"
            className="min-w-10 min-h-10 inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-elevated)]"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogle}
          disabled={busy}
          autoFocus
          className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:opacity-90 font-medium text-sm px-4 py-2.5 flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
        >
          Continue with Google
        </button>

        <div className="relative flex items-center py-1">
          <div className="flex-grow border-t border-[var(--border-subtle)]" />
          <span className="px-3 text-xs uppercase tracking-wider text-[var(--text-muted)]">
            or email
          </span>
          <div className="flex-grow border-t border-[var(--border-subtle)]" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          {mode === "register" && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium mb-1">
                Device or display name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Karthick's MacBook"
                className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-sm"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium mb-1">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-sm"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium mb-1">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-11 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] font-semibold text-sm px-4 py-2.5 hover:opacity-95 transition cursor-pointer disabled:opacity-50"
          >
            {busy
              ? "Working..."
              : mode === "signin"
              ? "Sign in"
              : "Create account"}
          </button>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)] text-xs">
          <button
            type="button"
            onClick={() => setMode(mode === "signin" ? "register" : "signin")}
            className="text-[var(--accent)] hover:underline font-medium cursor-pointer"
          >
            {mode === "signin"
              ? "Need an account? Register"
              : "Already have an account? Sign in"}
          </button>
          <button
            type="button"
            onClick={handleGuest}
            disabled={busy}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] underline cursor-pointer"
          >
            Continue as anonymous guest
          </button>
        </div>
      </div>
    </dialog>
  );
}
