import { describe, expect, it } from "vitest";
import {
  buildChunkIv,
  decryptChunk,
  deriveCloudSessionKey,
  deriveP2PSessionKey,
  encryptChunk,
  exportPublicKeyBase64,
  generateEcdhKeyPair,
  generateSaltBase64,
  generateSessionSecret,
  importPublicKeyBase64,
  randomBytes,
  unwrapSecretFromPeer,
  wrapSecretForPeer,
} from "@/lib/crypto/encryption";

describe("Encryption Manager (Web Crypto E2EE)", () => {
  it("derives identical P2P AES-256-GCM keys & SAS fingerprints across ECDH peers", async () => {
    const senderKP = await generateEcdhKeyPair();
    const receiverKP = await generateEcdhKeyPair();

    const senderPub = await importPublicKeyBase64(
      await exportPublicKeyBase64(senderKP.publicKey)
    );
    const receiverPub = await importPublicKeyBase64(
      await exportPublicKeyBase64(receiverKP.publicKey)
    );

    const transferId = "tx-ecdh-test-001";
    const salt = generateSaltBase64();

    const senderRes = await deriveP2PSessionKey({
      privateKey: senderKP.privateKey,
      peerPublicKey: receiverPub,
      transferId,
      password: "correct-horse-battery",
      passwordSalt: salt,
    });

    const receiverRes = await deriveP2PSessionKey({
      privateKey: receiverKP.privateKey,
      peerPublicKey: senderPub,
      transferId,
      password: "correct-horse-battery",
      passwordSalt: salt,
    });

    expect(senderRes.sasCode).toBe(receiverRes.sasCode);
    expect(senderRes.sasCode).toHaveLength(6);

    const noncePrefix = randomBytes(4);
    const plaintext = new TextEncoder().encode("AirSend high-speed chunk payload");
    const { iv, ciphertext } = await encryptChunk({
      aesKey: senderRes.aesKey,
      plaintext,
      noncePrefix,
      transferId,
      fileIndex: 0,
      chunkIndex: 42,
    });

    const decrypted = await decryptChunk({
      aesKey: receiverRes.aesKey,
      ciphertext,
      iv,
      transferId,
      fileIndex: 0,
      chunkIndex: 42,
    });

    expect(new TextDecoder().decode(decrypted)).toBe(
      "AirSend high-speed chunk payload"
    );

    // Reject AAD chunk-reordering / spoofing
    await expect(
      decryptChunk({
        aesKey: receiverRes.aesKey,
        ciphertext,
        iv,
        transferId,
        fileIndex: 0,
        chunkIndex: 43,
      })
    ).rejects.toThrow();
  });

  it("produces unique 96-bit IVs across file and chunk indices", () => {
    const prefix = new Uint8Array([1, 2, 3, 4]);
    const ivA = buildChunkIv(prefix, 0, 1);
    const ivB = buildChunkIv(prefix, 0, 2);
    const ivC = buildChunkIv(prefix, 1, 1);

    expect(Buffer.from(ivA).equals(Buffer.from(ivB))).toBe(false);
    expect(Buffer.from(ivA).equals(Buffer.from(ivC))).toBe(false);
    expect(ivA).toHaveLength(12);
  });

  it("supports cloud key derivation and ECDH secret wrapping", async () => {
    const secret = generateSessionSecret();
    const transferId = "tx-cloud-001";
    const senderKP = await generateEcdhKeyPair();
    const receiverKP = await generateEcdhKeyPair();

    const wrapped = await wrapSecretForPeer({
      secretToWrap: secret,
      senderPrivateKey: senderKP.privateKey,
      receiverPublicKey: receiverKP.publicKey,
      transferId,
    });

    const unwrapped = await unwrapSecretFromPeer({
      wrappedPayload: wrapped,
      receiverPrivateKey: receiverKP.privateKey,
      senderPublicKey: senderKP.publicKey,
      transferId,
    });

    expect(unwrapped).toBe(secret);

    const encKey = await deriveCloudSessionKey({
      sessionSecret: secret,
      transferId,
    });
    const decKey = await deriveCloudSessionKey({
      sessionSecret: unwrapped,
      transferId,
    });

    const iv = buildChunkIv(randomBytes(4), 2, 9);
    const { ciphertext } = await encryptChunk({
      aesKey: encKey,
      plaintext: new Uint8Array([9, 8, 7, 6]),
      noncePrefix: iv.subarray(0, 4),
      transferId,
      fileIndex: 2,
      chunkIndex: 9,
    });

    const plain = await decryptChunk({
      aesKey: decKey,
      ciphertext,
      iv,
      transferId,
      fileIndex: 2,
      chunkIndex: 9,
    });
    expect(Array.from(plain)).toEqual([9, 8, 7, 6]);
  });
});
