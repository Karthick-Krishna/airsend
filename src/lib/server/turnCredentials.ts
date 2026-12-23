import { createHmac } from "crypto";
import type { IceServerConfig, TurnCredentialsResponse } from "@/types/transfer";

const FALLBACK_STUN_SERVERS = [
  "stun:stun.l.google.com:19302",
  "stun:stun1.l.google.com:19302",
  "stun:stun.cloudflare.com:3478",
];

/**
 * Generates temporary Coturn REST API credentials (HMAC-SHA1)
 * per RFC / coturn `use-auth-secret` specification.
 * Supports TURN over UDP, TURN over TCP, TURN over TLS, and TURNS on port 443.
 */
export function generateTemporaryTurnCredentials(
  uid: string,
  transferId: string
): TurnCredentialsResponse {
  const stunUrls = (process.env.NEXT_PUBLIC_STUN_URLS || FALLBACK_STUN_SERVERS.join(","))
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);

  const iceServers: IceServerConfig[] = [{ urls: stunUrls }];

  const turnUrlsRaw = (process.env.TURN_URLS || "")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);
  const turnSecret = process.env.TURN_CREDENTIAL_SECRET || "";
  const ttl = Math.max(
    300,
    Math.min(86400, Number(process.env.TURN_CREDENTIAL_TTL_SECONDS || 3600))
  );

  if (turnUrlsRaw.length > 0 && turnSecret) {
    const expiryUnix = Math.floor(Date.now() / 1000) + ttl;
    const sanitizedUid = uid.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
    const sanitizedTx = transferId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
    const username = `${expiryUnix}:${sanitizedUid}:${sanitizedTx}`;
    const credential = createHmac("sha1", turnSecret)
      .update(username)
      .digest("base64");

    iceServers.push({
      urls: turnUrlsRaw,
      username,
      credential,
    });

    return {
      iceServers,
      ttl,
      expiresAt: expiryUnix * 1000,
      hasTurn: true,
    };
  }

  return {
    iceServers,
    ttl: 0,
    expiresAt: Date.now() + 3600_000,
    hasTurn: false,
  };
}
