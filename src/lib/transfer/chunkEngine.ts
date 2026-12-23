/**
 * Adaptive Chunk Transfer Engine & Wire Protocol
 *
 * Binary frame layout (big-endian):
 * [0..1]   Magic: 0x41 0x53 ("AS")
 * [2]      Version: 0x01
 * [3]      MessageType: PacketType
 * [4..7]   fileIndex (uint32)
 * [8..11]  chunkIndex (uint32)
 * [12..15] payloadLength (uint32)
 * [16..]   payload bytes (for CHUNK: 12B IV + AES-GCM ciphertext)
 */

export const PACKET_MAGIC_0 = 0x41; // 'A'
export const PACKET_MAGIC_1 = 0x53; // 'S'
export const PACKET_VERSION = 0x01;
export const PACKET_HEADER_SIZE = 16;

export enum PacketType {
  MANIFEST = 0x01,
  FILE_START = 0x02,
  CHUNK = 0x03,
  CHUNK_ACK = 0x04,
  FILE_END = 0x05,
  FILE_VERIFIED = 0x06,
  PAUSE = 0x07,
  RESUME = 0x08,
  CANCEL = 0x09,
  RESUME_STATE = 0x0a,
  TRANSFER_COMPLETE = 0x0b,
  FILE_FAILED = 0x0c,
}

export interface DecodedPacket {
  type: PacketType;
  fileIndex: number;
  chunkIndex: number;
  payload: Uint8Array;
}

export function encodePacket(
  type: PacketType,
  fileIndex: number,
  chunkIndex: number,
  payload: Uint8Array
): ArrayBuffer {
  const buffer = new ArrayBuffer(PACKET_HEADER_SIZE + payload.byteLength);
  const view = new DataView(buffer);
  view.setUint8(0, PACKET_MAGIC_0);
  view.setUint8(1, PACKET_MAGIC_1);
  view.setUint8(2, PACKET_VERSION);
  view.setUint8(3, type);
  view.setUint32(4, fileIndex >>> 0, false);
  view.setUint32(8, chunkIndex >>> 0, false);
  view.setUint32(12, payload.byteLength >>> 0, false);
  new Uint8Array(buffer, PACKET_HEADER_SIZE).set(payload);
  return buffer;
}

export function encodeJsonPacket(
  type: PacketType,
  fileIndex: number,
  chunkIndex: number,
  data: unknown
): ArrayBuffer {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return encodePacket(type, fileIndex, chunkIndex, bytes);
}

export function decodePacket(data: ArrayBuffer): DecodedPacket {
  if (data.byteLength < PACKET_HEADER_SIZE) {
    throw new Error(`Invalid packet: too short (${data.byteLength} bytes)`);
  }
  const view = new DataView(data);
  if (
    view.getUint8(0) !== PACKET_MAGIC_0 ||
    view.getUint8(1) !== PACKET_MAGIC_1 ||
    view.getUint8(2) !== PACKET_VERSION
  ) {
    throw new Error("Invalid AirSend packet magic or version");
  }
  const type = view.getUint8(3) as PacketType;
  const fileIndex = view.getUint32(4, false);
  const chunkIndex = view.getUint32(8, false);
  const payloadLength = view.getUint32(12, false);
  if (PACKET_HEADER_SIZE + payloadLength > data.byteLength) {
    throw new Error("Truncated AirSend packet payload");
  }
  const payload = new Uint8Array(data, PACKET_HEADER_SIZE, payloadLength);
  return { type, fileIndex, chunkIndex, payload };
}

export function decodeJsonPayload<T>(payload: Uint8Array): T {
  return JSON.parse(new TextDecoder().decode(payload)) as T;
}

/**
 * Adaptive chunk size controller:
 * - Starts conservatively at 64 KiB (safe across Safari/Firefox/Chrome SCTP)
 * - Scales up to maxAllowedChunkSize (capped at 256 KiB and SDP maxMessageSize - 1024)
 *   when throughput improves and packet loss / RTT remain healthy
 * - Scales down if congestion / high RTT / buffer saturation occurs
 */
export class AdaptiveChunkController {
  private currentChunkSize: number;
  private readonly minChunkSize = 32 * 1024; // 32 KiB
  private readonly maxChunkSize: number;
  private lastSampleTime = Date.now();
  private bytesSinceSample = 0;
  private bestThroughputBps = 0;

  constructor(maxMessageSize?: number) {
    const sctpSafeMax = maxMessageSize
      ? Math.max(32 * 1024, Math.min(256 * 1024, maxMessageSize - 1024))
      : 192 * 1024; // Conservative safe default below 256 KiB SCTP ceiling
    this.maxChunkSize = sctpSafeMax;
    this.currentChunkSize = Math.min(64 * 1024, this.maxChunkSize);
  }

  getChunkSize(): number {
    return this.currentChunkSize;
  }

  recordBytesSent(bytes: number, rttMs: number | null): number {
    this.bytesSinceSample += bytes;
    const now = Date.now();
    const elapsedMs = now - this.lastSampleTime;
    if (elapsedMs < 1500) {
      return this.currentChunkSize;
    }

    const throughputBps = (this.bytesSinceSample * 1000) / elapsedMs;
    this.bytesSinceSample = 0;
    this.lastSampleTime = now;

    if (rttMs !== null && rttMs > 350) {
      // High RTT / congested link: step down chunk size
      this.currentChunkSize = Math.max(
        this.minChunkSize,
        Math.floor(this.currentChunkSize / 2)
      );
      return this.currentChunkSize;
    }

    if (throughputBps > this.bestThroughputBps * 1.08) {
      this.bestThroughputBps = throughputBps;
      if (this.currentChunkSize < this.maxChunkSize) {
        this.currentChunkSize = Math.min(
          this.maxChunkSize,
          this.currentChunkSize + 32 * 1024
        );
      }
    } else if (
      this.bestThroughputBps > 0 &&
      throughputBps < this.bestThroughputBps * 0.65
    ) {
      this.currentChunkSize = Math.max(
        this.minChunkSize,
        this.currentChunkSize - 32 * 1024
      );
    }

    return this.currentChunkSize;
  }
}

/**
 * Real-time throughput & ETA calculator using a sliding time window.
 * Never fabricates speeds or progress.
 */
export class SpeedTracker {
  private readonly startTime = Date.now();
  private pausedDurationMs = 0;
  private pauseStartedAt: number | null = null;
  private totalBytes = 0;
  private samples: Array<{ t: number; bytes: number }> = [];
  private readonly windowMs = 2500;

  setPaused(paused: boolean): void {
    const now = Date.now();
    if (paused && this.pauseStartedAt === null) {
      this.pauseStartedAt = now;
    } else if (!paused && this.pauseStartedAt !== null) {
      this.pausedDurationMs += now - this.pauseStartedAt;
      this.pauseStartedAt = null;
    }
  }

  addBytes(bytes: number): void {
    const now = Date.now();
    this.totalBytes += bytes;
    this.samples.push({ t: now, bytes });
    const cutoff = now - this.windowMs;
    while (this.samples.length > 0 && this.samples[0]!.t < cutoff) {
      this.samples.shift();
    }
  }

  getMetrics(expectedTotalBytes: number): {
    bytesTransferred: number;
    currentSpeedBps: number;
    averageSpeedBps: number;
    elapsedSeconds: number;
    estimatedSecondsRemaining: number | null;
  } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    while (this.samples.length > 0 && this.samples[0]!.t < cutoff) {
      this.samples.shift();
    }

    const windowBytes = this.samples.reduce((sum, s) => sum + s.bytes, 0);
    const windowSpanSec =
      this.samples.length > 1
        ? Math.max(0.25, (now - this.samples[0]!.t) / 1000)
        : 1;
    const currentSpeedBps =
      this.pauseStartedAt !== null ? 0 : windowBytes / windowSpanSec;

    const activeMs =
      now -
      this.startTime -
      this.pausedDurationMs -
      (this.pauseStartedAt !== null ? now - this.pauseStartedAt : 0);
    const elapsedSeconds = Math.max(0.1, activeMs / 1000);
    const averageSpeedBps = this.totalBytes / elapsedSeconds;

    const remainingBytes = Math.max(0, expectedTotalBytes - this.totalBytes);
    const speedForEta =
      currentSpeedBps > 0 ? currentSpeedBps * 0.6 + averageSpeedBps * 0.4 : averageSpeedBps;
    const estimatedSecondsRemaining =
      speedForEta > 0 ? remainingBytes / speedForEta : null;

    return {
      bytesTransferred: this.totalBytes,
      currentSpeedBps,
      averageSpeedBps,
      elapsedSeconds,
      estimatedSecondsRemaining,
    };
  }
}

/**
 * Wait until RTCDataChannel bufferedAmount drops below lowThreshold.
 */
export function waitForDataChannelDrain(
  channel: RTCDataChannel,
  highWaterMark = 1024 * 1024, // 1 MiB
  lowWaterMark = 256 * 1024 // 256 KiB
): Promise<void> {
  if (channel.bufferedAmount <= highWaterMark) {
    return Promise.resolve();
  }

  channel.bufferedAmountLowThreshold = lowWaterMark;

  return new Promise<void>((resolve, reject) => {
    if (channel.readyState !== "open") {
      reject(new Error(`DataChannel not open (${channel.readyState})`));
      return;
    }

    const cleanup = () => {
      channel.removeEventListener("bufferedamountlow", onLow);
      channel.removeEventListener("close", onClose);
      channel.removeEventListener("error", onError);
      clearInterval(pollTimer);
    };

    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("DataChannel closed while waiting for buffer drain"));
    };
    const onError = () => {
      cleanup();
      reject(new Error("DataChannel error while waiting for buffer drain"));
    };

    // Defensive poll in case browser misses bufferedamountlow edge
    const pollTimer = setInterval(() => {
      if (channel.readyState !== "open") {
        onClose();
      } else if (channel.bufferedAmount <= lowWaterMark) {
        onLow();
      }
    }, 50);

    channel.addEventListener("bufferedamountlow", onLow);
    channel.addEventListener("close", onClose);
    channel.addEventListener("error", onError);
  });
}
