import { createHmac, randomInt } from "crypto";
import type { CodeFormat } from "@/types/transfer";

const ALPHANUMERIC_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

const BLOCKED_NUMERIC_CODES = new Set([
  "000000", "111111", "222222", "333333", "444444",
  "555555", "666666", "777777", "888888", "999999",
  "123456", "654321",
]);

function getTransferCodeSecret(): string {
  const secret = process.env.TRANSFER_CODE_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "TRANSFER_CODE_SECRET environment variable must be configured (>= 16 chars) in production"
      );
    }
    return "airsend-dev-only-code-secret-change-in-prod";
  }
  return secret;
}

export function normalizeTransferCode(rawCode: string): string {
  return rawCode.replace(/[\s-]+/g, "").toUpperCase();
}

export function generateTransferCode(format: CodeFormat): string {
  if (format === "numeric6") {
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
      if (!BLOCKED_NUMERIC_CODES.has(code)) {
        return code;
      }
    }
    return randomInt(100_000, 999_999).toString();
  }

  let chars = "";
  for (let i = 0; i < 10; i++) {
    chars += ALPHANUMERIC_CHARS[randomInt(0, ALPHANUMERIC_CHARS.length)]!;
  }
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}

export function hashTransferCode(rawCode: string): string {
  const normalized = normalizeTransferCode(rawCode);
  return createHmac("sha256", getTransferCodeSecret())
    .update(normalized)
    .digest("hex");
}
