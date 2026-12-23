"use client";

import Link from "next/link";
import { LogOut, Send, Settings, Shield, UserCheck, UserPlus } from "lucide-react";
import type { User } from "firebase/auth";
import { signOutUser } from "@/lib/auth/authService";

interface NavbarProps {
  user: User | null;
  isAdmin: boolean;
  onOpenAuth: () => void;
  onOpenSettings: () => void;
}

export function Navbar({
  user,
  isAdmin,
  onOpenAuth,
  onOpenSettings,
}: NavbarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 backdrop-blur-md">
      <a href="#main-content" className="skip-link visually-hidden">
        Skip to main content
      </a>
      <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2.5 font-bold text-lg tracking-tight"
        >
          <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm">
            <Send className="w-4 h-4" aria-hidden="true" />
          </span>
          <span>AirSend</span>
          <span className="hidden sm:inline-block text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            E2EE P2P
          </span>
        </Link>

        <nav aria-label="Primary" className="flex items-center gap-2">
          {isAdmin && (
            <Link
              href="/admin"
              className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 hover:opacity-90"
            >
              <Shield className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
              <span className="hidden sm:inline">Admin</span>
            </Link>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label="Open settings"
            className="min-w-10 min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90"
          >
            <Settings className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">Settings</span>
          </button>

          {user ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenAuth}
                className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90"
              >
                <UserCheck className="w-4 h-4 text-[var(--success)]" aria-hidden="true" />
                <span className="max-w-28 truncate">
                  {user.isAnonymous
                    ? "Guest"
                    : user.displayName || user.email?.split("@")[0] || "Account"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => void signOutUser()}
                aria-label="Sign out"
                className="min-w-10 min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] inline-flex items-center justify-center cursor-pointer hover:opacity-90"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="min-h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] px-4 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:opacity-95"
            >
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              Sign In
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}
