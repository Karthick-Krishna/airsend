import { Zip, ZipPassThrough } from "fflate";
import type { SelectedFileEntry } from "@/types/transfer";

const ALREADY_COMPRESSED_EXTENSIONS = new Set([
  "mp4", "mkv", "mov", "avi", "webm", "m4v",
  "jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "avif",
  "mp3", "aac", "ogg", "opus", "flac", "m4a",
  "zip", "rar", "7z", "gz", "bz2", "xz", "tar", "zst",
  "dmg", "iso", "apk", "ipa", "deb", "rpm", "pdf", "woff2",
]);

export function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0 || idx === filename.length - 1) return "";
  return filename.slice(idx + 1).toLowerCase();
}

export function isAlreadyCompressed(filename: string): boolean {
  return ALREADY_COMPRESSED_EXTENSIONS.has(getFileExtension(filename));
}

export function sanitizeRelativePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
}

export function buildSelectedEntries(
  files: FileList | File[]
): SelectedFileEntry[] {
  const list = Array.from(files);
  return list.map((file, index) => {
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
      file.name;
    const relativePath = sanitizeRelativePath(rawRel) || file.name;
    return {
      fileId: `f-${index}-${crypto.randomUUID().slice(0, 8)}`,
      file,
      name: file.name,
      relativePath,
      extension: getFileExtension(file.name),
      size: file.size,
      mimeType: file.type || "application/octet-stream",
    };
  });
}

/**
 * Recursively collect files & relative folder paths from Drag & Drop DataTransferItems.
 */
export async function extractDroppedFiles(
  dataTransfer: DataTransfer
): Promise<SelectedFileEntry[]> {
  const items = Array.from(dataTransfer.items || []);
  const collected: Array<{ file: File; relativePath: string }> = [];

  async function readEntry(
    entry: FileSystemEntry,
    parentPath: string
  ): Promise<void> {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      const relativePath = sanitizeRelativePath(
        parentPath ? `${parentPath}/${file.name}` : file.name
      );
      collected.push({ file, relativePath });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const entries = await readAllDirectoryEntries(reader);
      const nextPath = parentPath ? `${parentPath}/${dirEntry.name}` : dirEntry.name;
      for (const child of entries) {
        await readEntry(child, nextPath);
      }
    }
  }

  async function readAllDirectoryEntries(
    reader: FileSystemDirectoryReader
  ): Promise<FileSystemEntry[]> {
    const all: FileSystemEntry[] = [];
    while (true) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (batch.length === 0) break;
      all.push(...batch);
    }
    return all;
  }

  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));

  if (entries.length > 0) {
    for (const entry of entries) {
      await readEntry(entry, "");
    }
  } else {
    for (const file of Array.from(dataTransfer.files || [])) {
      collected.push({ file, relativePath: sanitizeRelativePath(file.name) });
    }
  }

  return collected.map((item, idx) => ({
    fileId: `f-${idx}-${crypto.randomUUID().slice(0, 8)}`,
    file: item.file,
    name: item.file.name,
    relativePath: item.relativePath || item.file.name,
    extension: getFileExtension(item.file.name),
    size: item.file.size,
    mimeType: item.file.type || "application/octet-stream",
  }));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return "0 KB/s";
  }
  const kbps = bytesPerSecond / 1024;
  if (kbps < 1024) {
    return `${kbps.toFixed(1)} KB/s`;
  }
  const mbps = kbps / 1024;
  return `${mbps.toFixed(2)} MB/s`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "Calculating...";
  }
  const total = Math.ceil(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/**
 * Memory-safe disk-backed file sink using:
 * 1. User-selected directory via File System Access API (when available)
 * 2. Origin Private File System (OPFS) for large streaming without RAM exhaustion
 * 3. In-memory chunk array fallback only if OPFS is unavailable
 */
export interface StreamingFileSink {
  writeChunk: (chunk: Uint8Array) => Promise<void>;
  finalize: () => Promise<{ file?: File; savedToDiskPath?: string }>;
  abort: () => Promise<void>;
}

export async function createStreamingFileSink(params: {
  transferId: string;
  relativePath: string;
  mimeType: string;
  directoryHandle?: FileSystemDirectoryHandle | null;
}): Promise<StreamingFileSink> {
  const safeRel = sanitizeRelativePath(params.relativePath) || "received-file";
  const parts = safeRel.split("/");
  const fileName = parts[parts.length - 1] || "received-file";

  // 1. Direct disk save if user granted directory access
  if (params.directoryHandle) {
    let dir = params.directoryHandle;
    for (let i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i]!, { create: true });
    }
    const fileHandle = await dir.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    return {
      async writeChunk(chunk: Uint8Array) {
        await writable.write(chunk as BufferSource);
      },
      async finalize() {
        await writable.close();
        return { savedToDiskPath: safeRel };
      },
      async abort() {
        await writable.abort().catch(() => {});
      },
    };
  }

  // 2. Origin Private File System (OPFS) — avoids holding multi-GB files in JS heap
  if (typeof navigator !== "undefined" && navigator.storage?.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory();
      const txDir = await root.getDirectoryHandle(`airsend-${params.transferId}`, {
        create: true,
      });
      const tempName = `${crypto.randomUUID()}-${fileName}`;
      const opfsHandle = await txDir.getFileHandle(tempName, { create: true });
      if (typeof opfsHandle.createWritable === "function") {
        const writable = await opfsHandle.createWritable();
        return {
          async writeChunk(chunk: Uint8Array) {
            await writable.write(chunk as BufferSource);
          },
          async finalize() {
            await writable.close();
            const rawFile = await opfsHandle.getFile();
            const typedFile = new File([rawFile], fileName, {
              type: params.mimeType || "application/octet-stream",
            });
            return { file: typedFile };
          },
          async abort() {
            await writable.abort().catch(() => {});
            await txDir.removeEntry(tempName).catch(() => {});
          },
        };
      }
    } catch {
      // Fall through to Blob-part fallback
    }
  }

  // 3. Blob parts fallback (for browsers without OPFS writable streams)
  const chunks: BlobPart[] = [];
  return {
    async writeChunk(chunk: Uint8Array) {
      chunks.push(new Uint8Array(chunk));
    },
    async finalize() {
      const file = new File(chunks, fileName, {
        type: params.mimeType || "application/octet-stream",
      });
      chunks.length = 0;
      return { file };
    },
    async abort() {
      chunks.length = 0;
    },
  };
}

/**
 * Create a streaming ZIP archive of received files without re-compressing
 * already-compressed formats (video, images, archives, audio).
 */
export async function buildStreamingZipDownload(
  files: Array<{ relativePath: string; file: File }>,
  archiveName = "airsend-transfer.zip"
): Promise<void> {
  const chunks: BlobPart[] = [];

  await new Promise<void>((resolve, reject) => {
    const zip = new Zip((err, data, final) => {
      if (err) {
        reject(err);
        return;
      }
      if (data.length > 0) {
        chunks.push(new Uint8Array(data));
      }
      if (final) resolve();
    });

    (async () => {
      for (const item of files) {
        const entry = new ZipPassThrough(item.relativePath);
        zip.add(entry);
        const reader = item.file.stream().getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            entry.push(new Uint8Array(0), true);
            break;
          }
          if (value) {
            entry.push(value, false);
          }
        }
      }
      zip.end();
    })().catch(reject);
  });

  const blob = new Blob(chunks, { type: "application/zip" });
  triggerBrowserDownload(blob, archiveName);
}

export function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
