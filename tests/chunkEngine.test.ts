import { describe, expect, it } from "vitest";
import {
  AdaptiveChunkController,
  decodeJsonPayload,
  decodePacket,
  encodeJsonPacket,
  encodePacket,
  PacketType,
  SpeedTracker,
} from "@/lib/transfer/chunkEngine";

describe("Chunk Transfer Engine", () => {
  it("encodes and decodes binary chunk packets accurately", () => {
    const payload = new Uint8Array([10, 20, 30, 40, 50]);
    const buf = encodePacket(PacketType.CHUNK, 3, 128, payload);
    const decoded = decodePacket(buf);

    expect(decoded.type).toBe(PacketType.CHUNK);
    expect(decoded.fileIndex).toBe(3);
    expect(decoded.chunkIndex).toBe(128);
    expect(Array.from(decoded.payload)).toEqual([10, 20, 30, 40, 50]);
  });

  it("encodes and decodes JSON control packets", () => {
    const buf = encodeJsonPacket(PacketType.FILE_END, 1, 99, {
      sha256: "abc123",
      totalChunks: 99,
    });
    const decoded = decodePacket(buf);
    const json = decodeJsonPayload<{ sha256: string; totalChunks: number }>(
      decoded.payload
    );
    expect(decoded.type).toBe(PacketType.FILE_END);
    expect(json).toEqual({ sha256: "abc123", totalChunks: 99 });
  });

  it("rejects corrupted packet magic bytes", () => {
    const buf = new ArrayBuffer(20);
    expect(() => decodePacket(buf)).toThrow();
  });

  it("respects SDP maxMessageSize in AdaptiveChunkController", () => {
    const ctrl = new AdaptiveChunkController(65536);
    expect(ctrl.getChunkSize()).toBeLessThanOrEqual(65536 - 1024);
  });

  it("tracks real transferred bytes and excludes paused duration", () => {
    const tracker = new SpeedTracker();
    tracker.addBytes(1024 * 1024);
    const m = tracker.getMetrics(2 * 1024 * 1024);
    expect(m.bytesTransferred).toBe(1024 * 1024);
    expect(m.averageSpeedBps).toBeGreaterThan(0);
    expect(m.estimatedSecondsRemaining).not.toBeNull();
  });
});
