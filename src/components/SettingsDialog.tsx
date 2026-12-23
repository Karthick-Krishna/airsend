"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Bell, Monitor, Moon, Settings, Sun, X } from "lucide-react";
import { useTheme, type ColorSchemePreference } from "@/components/ThemeProvider";
import { requestPushNotifications } from "@/lib/notifications/fcm";

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
  userUid?: string;
}

export function SettingsDialog({ open, onClose, userUid }: SettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { preference, systemScheme, setPreference } = useTheme();
  const [notifStatus, setNotifStatus] = useState<string>(
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported"
  );

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  async function enableNotifications() {
    if (!userUid) return;
    const token = await requestPushNotifications(userUid);
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotifStatus(Notification.permission);
    }
    if (!token && Notification.permission === "granted") {
      setNotifStatus("granted-local");
    }
  }

  const options: Array<{
    value: ColorSchemePreference;
    label: string;
    detail: string;
    icon: typeof Monitor;
  }> = [
    {
      value: "system",
      label: "System",
      detail: `Currently ${systemScheme}`,
      icon: Monitor,
    },
    { value: "light", label: "Light", detail: "Always light", icon: Sun },
    { value: "dark", label: "Dark", detail: "Always dark", icon: Moon },
  ];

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
      <div className="p-6 space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="w-5 h-5 text-[var(--accent)]" aria-hidden="true" />
            <h1 id={titleId} className="text-lg font-semibold">
              Settings & Preferences
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            autoFocus
            aria-label="Close settings"
            className="min-w-10 min-h-10 inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-elevated)]"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <fieldset className="space-y-2.5">
          <legend className="text-sm font-semibold">Appearance</legend>
          <p className="text-xs text-[var(--text-muted)]">
            Choose whether AirSend follows your operating system theme or pins a scheme.
          </p>
          <div className="grid grid-cols-3 gap-2.5 pt-1">
            {options.map((opt) => {
              const Icon = opt.icon;
              const selected = preference === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setPreference(opt.value)}
                  className={`min-h-14 rounded-xl border p-3 text-left transition cursor-pointer ${
                    selected
                      ? "border-[var(--accent)] bg-blue-500/10"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:opacity-90"
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <Icon className="w-4 h-4" aria-hidden="true" />
                    {opt.label}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    {opt.detail}
                  </div>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold flex items-center gap-1.5">
                <Bell className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
                Transfer Notifications
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                Receive alerts when a receiver joins or a transfer completes.
              </p>
            </div>
            <button
              type="button"
              disabled={!userUid || notifStatus === "granted" || notifStatus === "granted-local"}
              onClick={enableNotifications}
              className="min-h-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 text-xs font-medium cursor-pointer disabled:opacity-60"
            >
              {notifStatus === "granted" || notifStatus === "granted-local"
                ? "Enabled"
                : notifStatus === "denied"
                ? "Blocked in Browser"
                : "Enable"}
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[var(--bg-elevated)] p-3.5 text-xs text-[var(--text-muted)] space-y-1">
          <div className="font-semibold text-[var(--text-primary)]">
            Browser Lifecycle & Encryption Notice
          </div>
          <p>
            Direct peer-to-peer transfers require both sender and receiver browser tabs to
            remain open until SHA-256 verification completes. If you need asynchronous
            delivery after closing your browser, use Cloud Encrypted mode.
          </p>
        </div>
      </div>
    </dialog>
  );
}
