"use client";

import { useEffect, useId, useRef, useState } from "react";
import jsQR from "jsqr";
import { Camera, Upload, X } from "lucide-react";

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (rawValue: string) => void;
}

export function QrScannerModal({ open, onClose, onDetected }: QrScannerModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const titleId = useId();
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;

    async function startCamera() {
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Camera access is not available in this browser. Upload a QR image instead.");
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setScanning(true);
          tick();
        }
      } catch {
        setError("Camera permission denied or unavailable. You can upload a QR screenshot below.");
      }
    }

    async function tick() {
      if (cancelled) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState >= 2) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

          // Try native BarcodeDetector first if supported
          const win = window as unknown as {
            BarcodeDetector?: new (opts: { formats: string[] }) => {
              detect: (src: HTMLCanvasElement) => Promise<Array<{ rawValue: string }>>;
            };
          };
          if (win.BarcodeDetector) {
            try {
              const detector = new win.BarcodeDetector({ formats: ["qr_code"] });
              const found = await detector.detect(canvas);
              if (found[0]?.rawValue) {
                onDetected(found[0].rawValue);
                onClose();
                return;
              }
            } catch {
              // Fall back to jsQR
            }
          }

          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = jsQR(imageData.data, imageData.width, imageData.height);
          if (decoded?.data) {
            onDetected(decoded.data);
            onClose();
            return;
          }
        }
      }
      rafId = requestAnimationFrame(() => {
        void tick();
      });
    }

    void startCamera();

    return () => {
      cancelled = true;
      setScanning(false);
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [open, onClose, onDetected]);

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const img = new Image();
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const decoded = jsQR(imageData.data, imageData.width, imageData.height);
      if (decoded?.data) {
        onDetected(decoded.data);
        onClose();
      } else {
        setError("No QR code found in the selected image.");
      }
    };
    img.src = URL.createObjectURL(file);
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
      <div className="p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-[var(--accent)]" aria-hidden="true" />
            <h1 id={titleId} className="text-lg font-semibold">
              Scan AirSend QR Code
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            autoFocus
            aria-label="Close QR scanner"
            className="min-w-10 min-h-10 inline-flex items-center justify-center rounded-lg hover:bg-[var(--bg-elevated)]"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-sm text-[var(--warning)]"
          >
            {error}
          </div>
        )}

        <div className="relative overflow-hidden rounded-2xl bg-black aspect-video flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover"
          />
          {scanning && (
            <div className="pointer-events-none absolute inset-6 border-2 border-blue-400/70 rounded-xl" />
          )}
          <canvas ref={canvasRef} className="hidden" />
        </div>

        <label className="w-full min-h-11 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2.5 text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer hover:opacity-90">
          <Upload className="w-4 h-4" aria-hidden="true" />
          Scan QR from Image File
          <input
            type="file"
            accept="image/*"
            onChange={handleImageUpload}
            className="sr-only"
          />
        </label>
      </div>
    </dialog>
  );
}
