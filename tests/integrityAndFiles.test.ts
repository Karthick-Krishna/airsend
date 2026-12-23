import { describe, expect, it } from "vitest";
import {
  constantTimeEqualHex,
  createIncrementalSha256,
  sha256BytesHex,
} from "@/lib/crypto/integrity";
import {
  formatBytes,
  formatSpeed,
  isAlreadyCompressed,
  sanitizeRelativePath,
} from "@/lib/transfer/fileUtils";

describe("Integrity & File Utilities", () => {
  it("computes identical incremental SHA-256 across chunk boundaries", async () => {
    const full = new TextEncoder().encode("Hello AirSend global P2P transfer!");
    const expected = await sha256BytesHex(full);

    const hasher = await createIncrementalSha256();
    hasher.update(full.subarray(0, 10));
    hasher.update(full.subarray(10, 22));
    hasher.update(full.subarray(22));
    const actual = hasher.digestHex();

    expect(constantTimeEqualHex(actual, expected)).toBe(true);
    expect(constantTimeEqualHex(actual, "0".repeat(64))).toBe(false);
  });

  it("sanitizes directory traversal segments in relative paths", () => {
    expect(sanitizeRelativePath("../../etc/passwd")).toBe("etc/passwd");
    expect(sanitizeRelativePath("\\Projects\\AirSend\\src\\index.ts")).toBe(
      "Projects/AirSend/src/index.ts"
    );
  });

  it("identifies already-compressed formats to avoid wasted compression", () => {
    expect(isAlreadyCompressed("movie.mp4")).toBe(true);
    expect(isAlreadyCompressed("photo.jpg")).toBe(true);
    expect(isAlreadyCompressed("bundle.zip")).toBe(true);
    expect(isAlreadyCompressed("source.ts")).toBe(false);
  });

  it("formats bytes and transfer speeds accurately", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024 * 1024)).toBe("1.00 MB");
    expect(formatSpeed(512 * 1024)).toBe("512.0 KB/s");
    expect(formatSpeed(2.5 * 1024 * 1024)).toBe("2.50 MB/s");
  });
});
