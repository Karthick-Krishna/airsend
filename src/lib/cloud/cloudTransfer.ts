"use client";

import { ref, uploadBytesResumable } from "firebase/storage";
import { getFirebaseStorage } from "@/lib/firebase/client";
import { getIdToken } from "@/lib/auth/authService";
import {
  decryptChunk,
  deriveCloudSessionKey,
  encryptChunk,
  randomBytes,
} from "@/lib/crypto/encryption";
import {
  constantTimeEqualHex,
  createIncrementalSha256,
} from "@/lib/crypto/integrity";
import { SpeedTracker } from "@/lib/transfer/chunkEngine";
import { createStreamingFileSink } from "@/lib/transfer/fileUtils";
import {
  clearCloudCheckpoints,
  loadCloudPartCheckpoint,
  saveCloudPartCheckpoint,
} from "@/lib/transfer/resumeManager";
import type {
  SelectedFileEntry,
  TransferFileMeta,
  TransferProgressMetrics,
  TransferStatus,
} from "@/types/transfer";

const CLOUD_PART_SIZE = 4 * 1024 * 1024; // 4 MiB plaintext parts -> encrypted & uploaded resumably

export interface CloudTransferCallbacks {
  onStatusChange: (status: TransferStatus, detail?: string) => void;
  onProgress: (metrics: TransferProgressMetrics) => void;
  onFileReceived?: (entry: {
    fileIndex: number;
    meta: TransferFileMeta;
    file?: File;
    savedToDiskPath?: string;
    sha256Verified: boolean;
  }) => void;
  onComplete: (summary: {
    totalBytes: number;
    durationSeconds: number;
    averageSpeedBps: number;
  }) => void;
  onError: (error: Error) => void;
}

/**
 * Engine 3 — Cloud Upload Manager
 * Encrypts files locally in 4 MiB parts (AES-256-GCM) and uploads directly
 * from the browser to Firebase Cloud Storage using native resumable uploads.
 * Never routes file bytes through Vercel API routes.
 */
export class CloudUploadEngine {
  private readonly transferId: string;
  private readonly files: SelectedFileEntry[];
  private readonly sessionSecret: string;
  private readonly password?: string;
  private readonly passwordSalt?: string;
  private readonly callbacks: CloudTransferCallbacks;

  private isPaused = false;
  private isCancelled = false;
  private speedTracker = new SpeedTracker();
  private totalBytes: number;

  constructor(params: {
    transferId: string;
    files: SelectedFileEntry[];
    sessionSecret: string;
    password?: string;
    passwordSalt?: string;
    callbacks: CloudTransferCallbacks;
  }) {
    this.transferId = params.transferId;
    this.files = params.files;
    this.sessionSecret = params.sessionSecret;
    this.password = params.password;
    this.passwordSalt = params.passwordSalt;
    this.callbacks = params.callbacks;
    this.totalBytes = params.files.reduce((s, f) => s + f.size, 0);
  }

  async start(): Promise<TransferFileMeta[]> {
    try {
      this.callbacks.onStatusChange("cloud_upload");
      const token = await getIdToken();

      // Request server upload authorization & quota check
      const authRes = await fetch("/api/transfers/cloud/authorize-upload", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          transferId: this.transferId,
          totalBytes: this.totalBytes,
        }),
      });

      if (!authRes.ok) {
        const body = (await authRes.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(body.error || "Cloud upload authorization denied");
      }

      const aesKey = await deriveCloudSessionKey({
        sessionSecret: this.sessionSecret,
        transferId: this.transferId,
        password: this.password,
        passwordSalt: this.passwordSalt,
      });

      const storage = getFirebaseStorage();
      const completedMetas: TransferFileMeta[] = [];

      for (let fileIdx = 0; fileIdx < this.files.length; fileIdx++) {
        if (this.isCancelled) throw new Error("Upload cancelled");

        const entry = this.files[fileIdx]!;
        const totalParts = Math.max(1, Math.ceil(entry.size / CLOUD_PART_SIZE));
        const checkpoint = loadCloudPartCheckpoint(
          "upload",
          this.transferId,
          entry.fileId
        );
        const completedSet = new Set<number>(checkpoint?.completedParts || []);

        // Pre-credit bytes already uploaded on resume
        let skippedBytes = 0;
        completedSet.forEach((partIdx) => {
          const start = partIdx * CLOUD_PART_SIZE;
          const end = Math.min(start + CLOUD_PART_SIZE, entry.size);
          skippedBytes += Math.max(0, end - start);
        });
        if (skippedBytes > 0) {
          this.speedTracker.addBytes(skippedBytes);
        }

        const hasher = await createIncrementalSha256();
        // Hash full file incrementally for integrity verification
        for (let partIdx = 0; partIdx < totalParts; partIdx++) {
          if (this.isCancelled) throw new Error("Upload cancelled");
          while (this.isPaused) {
            if (this.isCancelled) throw new Error("Upload cancelled");
            await new Promise((r) => setTimeout(r, 150));
          }

          const start = partIdx * CLOUD_PART_SIZE;
          const end = Math.min(start + CLOUD_PART_SIZE, entry.size);
          const plainBuf = await entry.file.slice(start, end).arrayBuffer();
          const plainBytes = new Uint8Array(plainBuf);
          hasher.update(plainBytes);

          if (completedSet.has(partIdx)) {
            continue;
          }

          const noncePrefix = randomBytes(4);
          const { iv, ciphertext } = await encryptChunk({
            aesKey,
            plaintext: plainBytes,
            noncePrefix,
            transferId: this.transferId,
            fileIndex: fileIdx,
            chunkIndex: partIdx,
          });

          const encryptedPart = new Uint8Array(iv.length + ciphertext.length);
          encryptedPart.set(iv, 0);
          encryptedPart.set(ciphertext, iv.length);

          const partName = `part-${partIdx.toString().padStart(5, "0")}.enc`;
          const storageRef = ref(
            storage,
            `transfers/${this.transferId}/encrypted/${entry.fileId}/${partName}`
          );

          await this.uploadResumablePart(
            storageRef,
            encryptedPart,
            plainBytes.byteLength,
            fileIdx,
            entry.name
          );

          completedSet.add(partIdx);
          saveCloudPartCheckpoint("upload", {
            transferId: this.transferId,
            fileId: entry.fileId,
            completedParts: Array.from(completedSet),
            totalParts,
            partSize: CLOUD_PART_SIZE,
            updatedAt: Date.now(),
          });
        }

        const sha256 = hasher.digestHex();
        completedMetas.push({
          fileId: entry.fileId,
          name: entry.name,
          relativePath: entry.relativePath,
          extension: entry.extension,
          size: entry.size,
          mimeType: entry.mimeType,
          sha256,
          chunkSize: CLOUD_PART_SIZE,
          totalParts,
        });
      }

      // Finalize metadata + hashes in Firestore via trusted API
      const freshToken = await getIdToken();
      await fetch(`/api/transfers/${this.transferId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({
          action: "cloud_upload_complete",
          files: completedMetas,
        }),
      });

      clearCloudCheckpoints("upload", this.transferId);
      const metrics = this.speedTracker.getMetrics(this.totalBytes);
      this.callbacks.onComplete({
        totalBytes: this.totalBytes,
        durationSeconds: metrics.elapsedSeconds,
        averageSpeedBps: metrics.averageSpeedBps,
      });
      return completedMetas;
    } catch (err) {
      if (!this.isCancelled) {
        this.callbacks.onStatusChange("failed");
        this.callbacks.onError(
          err instanceof Error ? err : new Error("Cloud upload failed")
        );
      }
      throw err;
    }
  }

  private uploadResumablePart(
    storageRef: ReturnType<typeof ref>,
    data: Uint8Array,
    plaintextLen: number,
    fileIdx: number,
    fileName: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const task = uploadBytesResumable(storageRef, data, {
        contentType: "application/octet-stream",
        customMetadata: {
          transferId: this.transferId,
          encrypted: "AES-256-GCM",
        },
      });

      let lastTransferred = 0;

      task.on(
        "state_changed",
        (snapshot) => {
          const delta = snapshot.bytesTransferred - lastTransferred;
          if (delta > 0) {
            lastTransferred = snapshot.bytesTransferred;
            // Report proportional plaintext progress accurately
            const ratio =
              snapshot.totalBytes > 0
                ? delta / snapshot.totalBytes
                : 0;
            this.speedTracker.addBytes(Math.round(plaintextLen * ratio));
            const m = this.speedTracker.getMetrics(this.totalBytes);
            this.callbacks.onProgress({
              bytesTransferred: Math.min(m.bytesTransferred, this.totalBytes),
              totalBytes: this.totalBytes,
              percentage:
                this.totalBytes > 0
                  ? Math.min(100, (m.bytesTransferred / this.totalBytes) * 100)
                  : 100,
              currentSpeedBps: m.currentSpeedBps,
              averageSpeedBps: m.averageSpeedBps,
              remainingBytes: Math.max(0, this.totalBytes - m.bytesTransferred),
              estimatedSecondsRemaining: m.estimatedSecondsRemaining,
              elapsedSeconds: m.elapsedSeconds,
              currentFileIndex: fileIdx,
              currentFileName: fileName,
              currentChunkSize: CLOUD_PART_SIZE,
              rttMs: null,
              packetLossRate: null,
              candidateType: null,
              connectionMode: "cloud_storage",
            });
          }
        },
        (error) => reject(error),
        () => resolve()
      );
    });
  }

  pause(): void {
    this.isPaused = true;
    this.speedTracker.setPaused(true);
    this.callbacks.onStatusChange("paused");
  }

  resume(): void {
    this.isPaused = false;
    this.speedTracker.setPaused(false);
    this.callbacks.onStatusChange("cloud_upload");
  }

  cancel(): void {
    this.isCancelled = true;
    this.callbacks.onStatusChange("cancelled");
  }
}

/**
 * Engine 3 — Cloud Download Manager
 * Requests short-lived signed download URLs, downloads encrypted parts directly
 * from Firebase Cloud Storage, decrypts locally with AES-256-GCM, streams to disk/OPFS,
 * and verifies SHA-256 before marking completed.
 */
export class CloudDownloadEngine {
  private readonly transferId: string;
  private readonly files: TransferFileMeta[];
  private readonly sessionSecret: string;
  private readonly password?: string;
  private readonly passwordSalt?: string;
  private readonly directoryHandle?: FileSystemDirectoryHandle | null;
  private readonly callbacks: CloudTransferCallbacks;

  private isPaused = false;
  private isCancelled = false;
  private speedTracker = new SpeedTracker();
  private totalBytes: number;

  constructor(params: {
    transferId: string;
    files: TransferFileMeta[];
    sessionSecret: string;
    password?: string;
    passwordSalt?: string;
    directoryHandle?: FileSystemDirectoryHandle | null;
    callbacks: CloudTransferCallbacks;
  }) {
    this.transferId = params.transferId;
    this.files = params.files;
    this.sessionSecret = params.sessionSecret;
    this.password = params.password;
    this.passwordSalt = params.passwordSalt;
    this.directoryHandle = params.directoryHandle;
    this.callbacks = params.callbacks;
    this.totalBytes = params.files.reduce((s, f) => s + f.size, 0);
  }

  async start(): Promise<void> {
    try {
      this.callbacks.onStatusChange("cloud_download");
      const token = await getIdToken();

      const authRes = await fetch("/api/transfers/cloud/authorize-download", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ transferId: this.transferId }),
      });

      if (!authRes.ok) {
        const body = (await authRes.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(body.error || "Cloud download authorization denied");
      }

      const { downloadUrls } = (await authRes.json()) as {
        downloadUrls: Record<string, string[]>;
      };

      const aesKey = await deriveCloudSessionKey({
        sessionSecret: this.sessionSecret,
        transferId: this.transferId,
        password: this.password,
        passwordSalt: this.passwordSalt,
      });

      for (let fileIdx = 0; fileIdx < this.files.length; fileIdx++) {
        if (this.isCancelled) throw new Error("Download cancelled");
        const meta = this.files[fileIdx]!;
        const partUrls = downloadUrls[meta.fileId] || [];
        if (partUrls.length === 0) {
          throw new Error(`No cloud parts found for ${meta.name}`);
        }

        const sink = await createStreamingFileSink({
          transferId: this.transferId,
          relativePath: meta.relativePath,
          mimeType: meta.mimeType,
          directoryHandle: this.directoryHandle,
        });
        const hasher = await createIncrementalSha256();

        try {
          for (let partIdx = 0; partIdx < partUrls.length; partIdx++) {
            if (this.isCancelled) throw new Error("Download cancelled");
            while (this.isPaused) {
              if (this.isCancelled) throw new Error("Download cancelled");
              await new Promise((r) => setTimeout(r, 150));
            }

            const resp = await fetch(partUrls[partIdx]!);
            if (!resp.ok) {
              throw new Error(`Failed downloading part ${partIdx} (${resp.status})`);
            }
            const encBuf = new Uint8Array(await resp.arrayBuffer());
            if (encBuf.byteLength < 12 + 16) {
              throw new Error("Encrypted cloud part is corrupted");
            }

            const iv = encBuf.subarray(0, 12);
            const ciphertext = encBuf.subarray(12);
            const plain = await decryptChunk({
              aesKey,
              ciphertext,
              iv,
              transferId: this.transferId,
              fileIndex: fileIdx,
              chunkIndex: partIdx,
            });

            hasher.update(plain);
            await sink.writeChunk(plain);
            this.speedTracker.addBytes(plain.byteLength);

            const m = this.speedTracker.getMetrics(this.totalBytes);
            this.callbacks.onProgress({
              bytesTransferred: Math.min(m.bytesTransferred, this.totalBytes),
              totalBytes: this.totalBytes,
              percentage:
                this.totalBytes > 0
                  ? Math.min(100, (m.bytesTransferred / this.totalBytes) * 100)
                  : 100,
              currentSpeedBps: m.currentSpeedBps,
              averageSpeedBps: m.averageSpeedBps,
              remainingBytes: Math.max(0, this.totalBytes - m.bytesTransferred),
              estimatedSecondsRemaining: m.estimatedSecondsRemaining,
              elapsedSeconds: m.elapsedSeconds,
              currentFileIndex: fileIdx,
              currentFileName: meta.name,
              currentChunkSize: CLOUD_PART_SIZE,
              rttMs: null,
              packetLossRate: null,
              candidateType: null,
              connectionMode: "cloud_storage",
            });
          }

          this.callbacks.onStatusChange("verifying");
          const actualSha = hasher.digestHex();
          if (meta.sha256 && !constantTimeEqualHex(actualSha, meta.sha256)) {
            throw new Error(`SHA-256 verification failed for ${meta.name}`);
          }

          const finalized = await sink.finalize();
          this.callbacks.onFileReceived?.({
            fileIndex: fileIdx,
            meta: { ...meta, sha256: actualSha },
            file: finalized.file,
            savedToDiskPath: finalized.savedToDiskPath,
            sha256Verified: true,
          });
        } catch (err) {
          await sink.abort();
          throw err;
        }
      }

      clearCloudCheckpoints("download", this.transferId);

      // Mark transfer completed on server after receiver SHA-256 verification
      const freshToken = await getIdToken();
      await fetch(`/api/transfers/${this.transferId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${freshToken}`,
        },
        body: JSON.stringify({
          action: "complete",
          averageSpeedBps: this.speedTracker.getMetrics(this.totalBytes).averageSpeedBps,
          bytesTransferred: this.totalBytes,
          connectionMode: "cloud_storage",
        }),
      });

      const metrics = this.speedTracker.getMetrics(this.totalBytes);
      this.callbacks.onStatusChange("completed");
      this.callbacks.onComplete({
        totalBytes: this.totalBytes,
        durationSeconds: metrics.elapsedSeconds,
        averageSpeedBps: metrics.averageSpeedBps,
      });
    } catch (err) {
      if (!this.isCancelled) {
        this.callbacks.onStatusChange("failed");
        this.callbacks.onError(
          err instanceof Error ? err : new Error("Cloud download failed")
        );
      }
    }
  }

  pause(): void {
    this.isPaused = true;
    this.speedTracker.setPaused(true);
    this.callbacks.onStatusChange("paused");
  }

  resume(): void {
    this.isPaused = false;
    this.speedTracker.setPaused(false);
    this.callbacks.onStatusChange("cloud_download");
  }

  cancel(): void {
    this.isCancelled = true;
    this.callbacks.onStatusChange("cancelled");
  }
}
