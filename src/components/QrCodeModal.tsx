"use client";

import { useEffect, useId, useRef, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, QrCode, X } from "lucide-react";

interface QrCodeModalProps {
  open: boolean;
  onClose: () => void;
  code: string;
  shareUrl: string;
}

export function QrCodeModal({ open, onClose, code, shareUrl }: QrCodeModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [dataUrl, setDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  useEffect(() => {
    if (!open || !shareUrl) return;
    QRCode.toDataURL(shareUrl, {
      width: 280,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then(setDataUrl)
      .catch(() => {});
  }, [open, shareUrl]);

  async function copyLink() {
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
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
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <QrCode className="w-5 h-5 text-[var(--accent)]" aria-hidden="true" />
            <h1 id={titleId} className="text-lg font-semibold">
              Scan to receive files
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            autoFocus
            aria-label="Close QR dialog"
            className="min-w-10 min-h-10 inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-elevated)]"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-4">
          <div className="bg-white p-4 rounded-2xl border border-[var(--border-subtle)] shadow-sm">
            {dataUrl ? (
              <img
                src={dataUrl}
                alt={`QR code for AirSend transfer ${code}`}
                width={240}
                height={240}
                className="block rounded-lg"
              />
            ) : (
              <div className="w-60 h-60 flex items-center justify-center text-slate-500 text-sm">
                Generating QR...
              </div>
            )}
          </div>

          <div className="text-center">
            <div className="text-xs uppercase tracking-widest text-[var(--text-muted)]">
              Transfer Code
            </div>
            <div className="font-mono text-2xl font-bold tracking-[0.22em] mt-1">
              {code}
            </div>
          </div>

          <button
            type="button"
            onClick={copyLink}
            className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2.5 text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer hover:opacity-90"
          >
            {copied ? (
              <>
                <Check className="w-4 h-4 text-[var(--success)]" aria-hidden="true" />
                Encrypted Share Link Copied
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" aria-hidden="true" />
                Copy Encrypted Share Link
              </>
            )}
          </button>
        </div>
      </div>
    </dialog>
  );
}
