import { describe, expect, it } from "vitest";
import {
  generateTransferCode,
  hashTransferCode,
  normalizeTransferCode,
} from "@/lib/server/transferCodes";
import { generateTemporaryTurnCredentials } from "@/lib/server/turnCredentials";

describe("Server Transfer Codes & TURN Credential Generator", () => {
  it("generates valid 6-digit and 10-char codes and hashes deterministically", () => {
    const numCode = generateTransferCode("numeric6");
    expect(numCode).toMatch(/^\d{6}$/);

    const alphaCode = generateTransferCode("alphanumeric10");
    expect(alphaCode).toMatch(/^[23456789A-Z]{5}-[23456789A-Z]{5}$/);

    const h1 = hashTransferCode(alphaCode);
    const h2 = hashTransferCode(normalizeTransferCode(alphaCode).toLowerCase());
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
  });

  it("generates temporary HMAC-SHA1 TURN credentials when configured", () => {
    process.env.TURN_URLS =
      "turn:turn.example.com:3478?transport=udp,turns:turn.example.com:443?transport=tcp";
    process.env.TURN_CREDENTIAL_SECRET = "super-secret-coturn-key";
    process.env.TURN_CREDENTIAL_TTL_SECONDS = "1800";

    const res = generateTemporaryTurnCredentials("user-123", "tx-999");
    expect(res.hasTurn).toBe(true);
    expect(res.ttl).toBe(1800);
    expect(res.iceServers.length).toBe(2);
    expect(res.iceServers[1]?.username).toContain("user-123");
    expect(res.iceServers[1]?.credential).toBeTruthy();
  });
});
