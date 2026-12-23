/**
 * Resume & Recovery State Manager (IndexedDB + localStorage metadata)
 *
 * Persists:
 * - Cloud resumable upload checkpoints (completed part indices per file)
 * - Cloud resumable download checkpoints (completed part indices per file)
 * - Direct P2P transfer progress checkpoints (last verified fileIndex + chunkIndex + byteOffset)
 */

export interface DirectResumeCheckpoint {
  transferId: string;
  fileIndex: number;
  chunkIndex: number;
  byteOffset: number;
  updatedAt: number;
}

export interface CloudPartCheckpoint {
  transferId: string;
  fileId: string;
  completedParts: number[];
  totalParts: number;
  partSize: number;
  sha256?: string;
  updatedAt: number;
}

const DIRECT_KEY_PREFIX = "airsend_direct_resume_";
const CLOUD_KEY_PREFIX = "airsend_cloud_resume_";

export function saveDirectResumeCheckpoint(
  checkpoint: DirectResumeCheckpoint
): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      `${DIRECT_KEY_PREFIX}${checkpoint.transferId}`,
      JSON.stringify(checkpoint)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function loadDirectResumeCheckpoint(
  transferId: string
): DirectResumeCheckpoint | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(`${DIRECT_KEY_PREFIX}${transferId}`);
    if (!raw) return null;
    return JSON.parse(raw) as DirectResumeCheckpoint;
  } catch {
    return null;
  }
}

export function clearDirectResumeCheckpoint(transferId: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(`${DIRECT_KEY_PREFIX}${transferId}`);
  } catch {
    // ignore
  }
}

export function saveCloudPartCheckpoint(
  direction: "upload" | "download",
  checkpoint: CloudPartCheckpoint
): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      `${CLOUD_KEY_PREFIX}${direction}_${checkpoint.transferId}_${checkpoint.fileId}`,
      JSON.stringify(checkpoint)
    );
  } catch {
    // ignore
  }
}

export function loadCloudPartCheckpoint(
  direction: "upload" | "download",
  transferId: string,
  fileId: string
): CloudPartCheckpoint | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(
      `${CLOUD_KEY_PREFIX}${direction}_${transferId}_${fileId}`
    );
    if (!raw) return null;
    return JSON.parse(raw) as CloudPartCheckpoint;
  } catch {
    return null;
  }
}

export function clearCloudCheckpoints(
  direction: "upload" | "download",
  transferId: string
): void {
  if (typeof window === "undefined") return;
  try {
    const prefix = `${CLOUD_KEY_PREFIX}${direction}_${transferId}_`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        localStorage.removeItem(k);
      }
    }
  } catch {
    // ignore
  }
}
