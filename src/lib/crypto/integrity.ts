import { createSHA256 } from "hash-wasm";

export interface IncrementalHasher {
  update: (chunk: Uint8Array) => void;
  digestHex: () => string;
}

/**
 * Creates a streaming, constant-memory SHA-256 hasher using hash-wasm.
 * Safe for multi-gigabyte files without loading the file into memory.
 */
export async function createIncrementalSha256(): Promise<IncrementalHasher> {
  const hasher = await createSHA256();
  hasher.init();
  return {
    update(chunk: Uint8Array) {
      hasher.update(chunk);
    },
    digestHex(): string {
      return hasher.digest("hex");
    },
  };
}

/**
 * Compute SHA-256 of a Blob/File using fixed 2 MiB slice streaming.
 */
export async function hashFileStreaming(
  file: Blob,
  onProgress?: (bytesHashed: number) => void
): Promise<string> {
  const hasher = await createIncrementalSha256();
  const sliceSize = 2 * 1024 * 1024; // 2 MiB
  let offset = 0;

  while (offset < file.size) {
    const end = Math.min(offset + sliceSize, file.size);
    const buffer = await file.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(buffer));
    offset = end;
    onProgress?.(offset);
  }

  return hasher.digestHex();
}

export async function sha256BytesHex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
