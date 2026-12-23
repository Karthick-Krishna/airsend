/**
 * End-to-End Encryption Manager (Web Crypto API)
 *
 * - AES-256-GCM per-chunk authenticated encryption
 * - Unique 96-bit IV per chunk: [4B random session prefix | 4B fileIndex | 4B chunkIndex]
 * - ECDH P-256 + HKDF-SHA-256 for live P2P key agreement
 * - Optional PBKDF2-SHA-256 password binding
 * - Separate high-entropy sessionSecret (kept in URL fragment / QR, never stored on server)
 */

const TEXT_ENCODER = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(b64u: string): Uint8Array {
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

export function generateSessionSecret(): string {
  return toBase64Url(randomBytes(32));
}

export function generateSaltBase64(): string {
  return toBase64Url(randomBytes(16));
}

export async function generateEcdhKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"]
  );
}

export async function exportPublicKeyBase64(publicKey: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey("raw", publicKey);
  return toBase64Url(new Uint8Array(raw));
}

export async function importPublicKeyBase64(rawBase64Url: string): Promise<CryptoKey> {
  const bytes = fromBase64Url(rawBase64Url);
  return crypto.subtle.importKey(
    "raw",
    bytes as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    []
  );
}

async function derivePasswordKeyMaterial(
  password: string,
  saltBase64Url: string
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    TEXT_ENCODER.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: fromBase64Url(saltBase64Url) as BufferSource,
      iterations: 210_000,
    },
    keyMaterial,
    256
  );
  return new Uint8Array(bits);
}

async function hkdfDeriveAesGcmKey(
  ikmBytes: Uint8Array,
  saltBytes: Uint8Array,
  infoText: string,
  extractable = false
): Promise<CryptoKey> {
  const hkdfKey = await crypto.subtle.importKey(
    "raw",
    ikmBytes as BufferSource,
    "HKDF",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: saltBytes as BufferSource,
      info: TEXT_ENCODER.encode(infoText),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    extractable,
    ["encrypt", "decrypt"]
  );
}

export async function deriveP2PSessionKey(params: {
  privateKey: CryptoKey;
  peerPublicKey: CryptoKey;
  transferId: string;
  password?: string;
  passwordSalt?: string;
}): Promise<{ aesKey: CryptoKey; sasCode: string }> {
  const ecdhBits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: params.peerPublicKey },
      params.privateKey,
      256
    )
  );

  let combinedIkm: Uint8Array;
  if (params.password && params.passwordSalt) {
    const pwdBits = await derivePasswordKeyMaterial(
      params.password,
      params.passwordSalt
    );
    combinedIkm = new Uint8Array(ecdhBits.length + pwdBits.length);
    combinedIkm.set(ecdhBits, 0);
    combinedIkm.set(pwdBits, ecdhBits.length);
  } else {
    combinedIkm = ecdhBits;
  }

  const saltBytes = TEXT_ENCODER.encode(`AirSend-Salt:${params.transferId}`);
  const aesKey = await hkdfDeriveAesGcmKey(
    combinedIkm,
    saltBytes,
    `AirSend-P2P-AES256GCM-v1:${params.transferId}`,
    false
  );

  // Derive a 6-character Safety Authentication String (SAS) for human MITM verification
  const sasDigest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new Uint8Array([...ecdhBits, ...TEXT_ENCODER.encode(params.transferId)])
    )
  );
  const sasNum =
    ((sasDigest[0]! << 16) | (sasDigest[1]! << 8) | sasDigest[2]!) % 1_000_000;
  const sasCode = sasNum.toString().padStart(6, "0");

  return { aesKey, sasCode };
}

export async function deriveCloudSessionKey(params: {
  sessionSecret: string;
  transferId: string;
  password?: string;
  passwordSalt?: string;
  extractable?: boolean;
}): Promise<CryptoKey> {
  const secretBytes = fromBase64Url(params.sessionSecret);
  let combinedIkm: Uint8Array;
  if (params.password && params.passwordSalt) {
    const pwdBits = await derivePasswordKeyMaterial(
      params.password,
      params.passwordSalt
    );
    combinedIkm = new Uint8Array(secretBytes.length + pwdBits.length);
    combinedIkm.set(secretBytes, 0);
    combinedIkm.set(pwdBits, secretBytes.length);
  } else {
    combinedIkm = secretBytes;
  }

  const saltBytes = TEXT_ENCODER.encode(`AirSend-Cloud-Salt:${params.transferId}`);
  return hkdfDeriveAesGcmKey(
    combinedIkm,
    saltBytes,
    `AirSend-Cloud-AES256GCM-v1:${params.transferId}`,
    params.extractable ?? false
  );
}

/**
 * Wrap the raw 32-byte cloud session secret using an ECDH pairwise key
 * so an approved live receiver who typed only the 6-digit code can decrypt cloud fallback
 * without the server ever seeing the secret.
 */
export async function wrapSecretForPeer(params: {
  secretToWrap: string;
  senderPrivateKey: CryptoKey;
  receiverPublicKey: CryptoKey;
  transferId: string;
}): Promise<string> {
  const { aesKey } = await deriveP2PSessionKey({
    privateKey: params.senderPrivateKey,
    peerPublicKey: params.receiverPublicKey,
    transferId: `wrap:${params.transferId}`,
  });
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      aesKey,
      TEXT_ENCODER.encode(params.secretToWrap)
    )
  );
  const combined = new Uint8Array(iv.length + ciphertext.length);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.length);
  return toBase64Url(combined);
}

export async function unwrapSecretFromPeer(params: {
  wrappedPayload: string;
  receiverPrivateKey: CryptoKey;
  senderPublicKey: CryptoKey;
  transferId: string;
}): Promise<string> {
  const { aesKey } = await deriveP2PSessionKey({
    privateKey: params.receiverPrivateKey,
    peerPublicKey: params.senderPublicKey,
    transferId: `wrap:${params.transferId}`,
  });
  const raw = fromBase64Url(params.wrappedPayload);
  const iv = raw.subarray(0, 12);
  const ciphertext = raw.subarray(12);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    aesKey,
    ciphertext as BufferSource
  );
  return new TextDecoder().decode(plaintext);
}

/**
 * Build a deterministic, collision-free 12-byte IV:
 * [4 bytes sessionNoncePrefix] + [4 bytes fileIndex BE] + [4 bytes chunkIndex BE]
 */
export function buildChunkIv(
  noncePrefix: Uint8Array,
  fileIndex: number,
  chunkIndex: number
): Uint8Array {
  const iv = new Uint8Array(12);
  iv.set(noncePrefix.subarray(0, 4), 0);
  const view = new DataView(iv.buffer);
  view.setUint32(4, fileIndex >>> 0, false);
  view.setUint32(8, chunkIndex >>> 0, false);
  return iv;
}

export function buildChunkAad(
  transferId: string,
  fileIndex: number,
  chunkIndex: number
): Uint8Array {
  return TEXT_ENCODER.encode(`${transferId}:${fileIndex}:${chunkIndex}`);
}

export async function encryptChunk(params: {
  aesKey: CryptoKey;
  plaintext: Uint8Array;
  noncePrefix: Uint8Array;
  transferId: string;
  fileIndex: number;
  chunkIndex: number;
}): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }> {
  const iv = buildChunkIv(params.noncePrefix, params.fileIndex, params.chunkIndex);
  const aad = buildChunkAad(params.transferId, params.fileIndex, params.chunkIndex);
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: iv as BufferSource,
      additionalData: aad as BufferSource,
      tagLength: 128,
    },
    params.aesKey,
    params.plaintext as BufferSource
  );
  return { iv, ciphertext: new Uint8Array(encrypted) };
}

export async function decryptChunk(params: {
  aesKey: CryptoKey;
  ciphertext: Uint8Array;
  iv: Uint8Array;
  transferId: string;
  fileIndex: number;
  chunkIndex: number;
}): Promise<Uint8Array> {
  const aad = buildChunkAad(params.transferId, params.fileIndex, params.chunkIndex);
  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: params.iv as BufferSource,
      additionalData: aad as BufferSource,
      tagLength: 128,
    },
    params.aesKey,
    params.ciphertext as BufferSource
  );
  return new Uint8Array(decrypted);
}
