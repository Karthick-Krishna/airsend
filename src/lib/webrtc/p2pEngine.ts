"use client";

import type {
  ConnectionMode,
  SelectedFileEntry,
  TransferFileMeta,
  TransferProgressMetrics,
  TransferStatus,
} from "@/types/transfer";
import {
  decryptChunk,
  deriveP2PSessionKey,
  encryptChunk,
  exportPublicKeyBase64,
  fromBase64Url,
  generateEcdhKeyPair,
  importPublicKeyBase64,
  randomBytes,
  toBase64Url,
} from "@/lib/crypto/encryption";
import {
  constantTimeEqualHex,
  createIncrementalSha256,
  type IncrementalHasher,
} from "@/lib/crypto/integrity";
import {
  AdaptiveChunkController,
  decodeJsonPayload,
  decodePacket,
  encodeJsonPacket,
  encodePacket,
  PacketType,
  SpeedTracker,
  waitForDataChannelDrain,
} from "@/lib/transfer/chunkEngine";
import {
  createStreamingFileSink,
  type StreamingFileSink,
} from "@/lib/transfer/fileUtils";
import {
  fetchTurnCredentials,
  getDefaultStunConfig,
  inspectPeerConnectionStats,
} from "@/lib/webrtc/iceConfig";
import { SignalingManager } from "@/lib/webrtc/signaling";
import {
  clearDirectResumeCheckpoint,
  loadDirectResumeCheckpoint,
  saveDirectResumeCheckpoint,
} from "@/lib/transfer/resumeManager";

export interface P2PEngineCallbacks {
  onStatusChange: (status: TransferStatus, detail?: string) => void;
  onConnectionModeChange: (mode: ConnectionMode) => void;
  onProgress: (metrics: TransferProgressMetrics) => void;
  onSasCode?: (sasCode: string) => void;
  onFileReceived?: (entry: {
    fileIndex: number;
    meta: TransferFileMeta;
    file?: File;
    savedToDiskPath?: string;
    sha256Verified: boolean;
  }) => void;
  onComplete: (summary: {
    totalBytes: number;
    durationSeconds: number;
    averageSpeedBps: number;
    connectionMode: ConnectionMode;
  }) => void;
  onError: (error: Error, canFallbackToCloud: boolean) => void;
}

interface FileStartPayload {
  fileIndex: number;
  fileId: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
  noncePrefixB64: string;
  resumeByteOffset: number;
  resumeChunkIndex: number;
}

interface FileEndPayload {
  fileIndex: number;
  sha256: string;
  totalChunks: number;
}

interface ResumeStatePayload {
  fileIndex: number;
  byteOffset: number;
  chunkIndex: number;
}

function parseSdpMaxMessageSize(sdp?: string): number | undefined {
  if (!sdp) return undefined;
  const match = sdp.match(/a=max-message-size:(\d+)/);
  return match ? parseInt(match[1]!, 10) : undefined;
}

export class P2PSenderEngine {
  private readonly transferId: string;
  private readonly senderUid: string;
  private readonly receiverUid: string;
  private readonly files: SelectedFileEntry[];
  private readonly password?: string;
  private readonly passwordSalt?: string;
  private readonly callbacks: P2PEngineCallbacks;

  private signaling: SignalingManager;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private keyPair: CryptoKeyPair | null = null;
  private aesKey: CryptoKey | null = null;
  private speedTracker = new SpeedTracker();
  private chunkController: AdaptiveChunkController | null = null;
  private statsInterval: ReturnType<typeof setInterval> | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;

  private isPaused = false;
  private isCancelled = false;
  private isCompleted = false;
  private reconnectAttempts = 0;
  private readonly maxReconnectAttempts = 3;
  private forceRelay = false;
  private currentMode: ConnectionMode = "pending";
  private lastRttMs: number | null = null;
  private lastPacketLoss: number | null = null;
  private lastCandidateType: TransferProgressMetrics["candidateType"] = null;
  private totalTransferBytes: number;
  private sendingStarted = false;

  // Track acknowledgments and resume point
  private verifiedFiles = new Set<number>();
  private resumeWaiter: ((state: ResumeStatePayload) => void) | null = null;
  private fileVerifiedWaiters = new Map<
    number,
    { resolve: () => void; reject: (err: Error) => void }
  >();
  private completeAckWaiter: (() => void) | null = null;

  constructor(params: {
    transferId: string;
    senderUid: string;
    receiverUid: string;
    files: SelectedFileEntry[];
    password?: string;
    passwordSalt?: string;
    callbacks: P2PEngineCallbacks;
  }) {
    this.transferId = params.transferId;
    this.senderUid = params.senderUid;
    this.receiverUid = params.receiverUid;
    this.files = params.files;
    this.password = params.password;
    this.passwordSalt = params.passwordSalt;
    this.callbacks = params.callbacks;
    this.signaling = new SignalingManager(params.transferId);
    this.totalTransferBytes = params.files.reduce((s, f) => s + f.size, 0);
  }

  async start(): Promise<void> {
    this.callbacks.onStatusChange("connecting");
    await this.signaling.setPresence("sender", this.senderUid, true);

    this.keyPair = await generateEcdhKeyPair();
    const pubB64 = await exportPublicKeyBase64(this.keyPair.publicKey);
    await this.signaling.publishSenderPublicKey(pubB64);

    // Wait for receiver ECDH public key to derive E2EE session key
    this.signaling.onReceiverPublicKey(this.receiverUid, async (peerPubB64) => {
      if (!this.keyPair || this.aesKey) return;
      try {
        const peerPub = await importPublicKeyBase64(peerPubB64);
        const { aesKey, sasCode } = await deriveP2PSessionKey({
          privateKey: this.keyPair.privateKey,
          peerPublicKey: peerPub,
          transferId: this.transferId,
          password: this.password,
          passwordSalt: this.passwordSalt,
        });
        this.aesKey = aesKey;
        this.callbacks.onSasCode?.(sasCode);
      } catch (err) {
        this.callbacks.onError(
          err instanceof Error ? err : new Error("Key derivation failed"),
          true
        );
      }
    });

    await this.initializePeerConnection(false);
  }

  private async initializePeerConnection(relayOnly: boolean): Promise<void> {
    this.cleanupPeer();
    this.forceRelay = relayOnly;

    const turnCreds = await fetchTurnCredentials(this.transferId);
    const iceServers =
      turnCreds.iceServers.length > 0
        ? turnCreds.iceServers
        : getDefaultStunConfig();

    const pc = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: relayOnly ? "relay" : "all",
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    this.pc = pc;

    const dc = pc.createDataChannel("airsend-transfer-v1", {
      ordered: true,
    });
    dc.binaryType = "arraybuffer";
    this.dc = dc;
    this.attachDataChannelListeners(dc);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void this.signaling.pushIceCandidate(
          "sender",
          this.senderUid,
          ev.candidate.toJSON()
        );
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.isCancelled || this.isCompleted) return;
      const state = pc.iceConnectionState;
      if (state === "failed" || state === "disconnected") {
        void this.handleDisconnectOrFailure(state);
      } else if (state === "connected" || state === "completed") {
        this.clearConnectTimeout();
        void this.refreshTelemetry();
      }
    };

    this.signaling.onAnswer(async (answer) => {
      if (!this.pc || this.pc.signalingState === "closed") return;
      if (
        answer.receiverUid &&
        answer.receiverUid !== this.receiverUid
      ) {
        return;
      }
      if (this.pc.signalingState === "have-local-offer") {
        const remoteMax = parseSdpMaxMessageSize(answer.sdp);
        this.chunkController = new AdaptiveChunkController(remoteMax);
        await this.pc.setRemoteDescription({
          type: answer.type,
          sdp: answer.sdp,
        });
      }
    });

    this.signaling.onRemoteIceCandidates(
      "receiver",
      this.receiverUid,
      async (candidate) => {
        if (!this.pc || this.pc.signalingState === "closed") return;
        try {
          await this.pc.addIceCandidate(candidate);
        } catch {
          // Ignore candidates arriving before remoteDescription or after close
        }
      }
    );

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.signaling.publishOffer(offer);

    this.startConnectTimeout();
    this.startTelemetryPolling();
  }

  private startConnectTimeout(): void {
    this.clearConnectTimeout();
    this.connectTimeout = setTimeout(() => {
      if (this.isCancelled || this.isCompleted) return;
      if (this.dc?.readyState !== "open") {
        void this.handleDisconnectOrFailure("timeout");
      }
    }, 15_000);
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  private async handleDisconnectOrFailure(reason: string): Promise<void> {
    if (this.isCancelled || this.isCompleted) return;
    this.reconnectAttempts++;

    if (this.reconnectAttempts > this.maxReconnectAttempts) {
      this.callbacks.onStatusChange("failed", `Connection failed (${reason})`);
      this.callbacks.onError(
        new Error(
          "Direct & TURN relay connections failed. Switch to Cloud Encrypted transfer to continue."
        ),
        true
      );
      return;
    }

    this.callbacks.onStatusChange(
      "reconnecting",
      this.forceRelay
        ? `Reconnecting TURN relay (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`
        : "Direct route unavailable — escalating to TURN relay"
    );

    // First retry attempts ICE restart; second escalates to TURN relay explicitly
    if (!this.forceRelay && this.reconnectAttempts >= 1) {
      await this.initializePeerConnection(true);
    } else if (this.pc) {
      try {
        const offer = await this.pc.createOffer({ iceRestart: true });
        await this.pc.setLocalDescription(offer);
        await this.signaling.publishOffer(offer);
        this.startConnectTimeout();
      } catch {
        await this.initializePeerConnection(true);
      }
    }
  }

  private attachDataChannelListeners(dc: RTCDataChannel): void {
    dc.onopen = async () => {
      this.clearConnectTimeout();
      this.reconnectAttempts = 0;
      await this.refreshTelemetry();
      if (!this.chunkController) {
        this.chunkController = new AdaptiveChunkController();
      }
      if (!this.sendingStarted) {
        this.sendingStarted = true;
        void this.runSendLoop();
      }
    };

    dc.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      try {
        const pkt = decodePacket(ev.data);
        this.handleControlPacket(pkt.type, pkt.fileIndex, pkt.payload);
      } catch {
        // Ignore malformed control packets
      }
    };

    dc.onclose = () => {
      if (!this.isCancelled && !this.isCompleted) {
        void this.handleDisconnectOrFailure("datachannel_closed");
      }
    };
  }

  private handleControlPacket(
    type: PacketType,
    fileIndex: number,
    payload: Uint8Array
  ): void {
    if (type === PacketType.RESUME_STATE) {
      const state = decodeJsonPayload<ResumeStatePayload>(payload);
      this.resumeWaiter?.(state);
      this.resumeWaiter = null;
    } else if (type === PacketType.FILE_VERIFIED) {
      this.verifiedFiles.add(fileIndex);
      const waiter = this.fileVerifiedWaiters.get(fileIndex);
      if (waiter) {
        this.fileVerifiedWaiters.delete(fileIndex);
        waiter.resolve();
      }
    } else if (type === PacketType.FILE_FAILED) {
      const info = decodeJsonPayload<{ reason?: string }>(payload);
      const waiter = this.fileVerifiedWaiters.get(fileIndex);
      if (waiter) {
        this.fileVerifiedWaiters.delete(fileIndex);
        waiter.reject(new Error(info.reason || "Receiver integrity verification failed"));
      }
    } else if (type === PacketType.PAUSE) {
      this.isPaused = true;
      this.speedTracker.setPaused(true);
      this.callbacks.onStatusChange("paused");
    } else if (type === PacketType.RESUME) {
      this.isPaused = false;
      this.speedTracker.setPaused(false);
      this.callbacks.onStatusChange("transferring");
    } else if (type === PacketType.CANCEL) {
      this.isCancelled = true;
      this.callbacks.onStatusChange("cancelled");
      this.dispose();
    } else if (type === PacketType.TRANSFER_COMPLETE) {
      this.completeAckWaiter?.();
      this.completeAckWaiter = null;
    }
  }

  private async waitForAesKey(): Promise<CryptoKey> {
    const start = Date.now();
    while (!this.aesKey) {
      if (this.isCancelled) throw new Error("Transfer cancelled");
      if (Date.now() - start > 20_000) {
        throw new Error("Timed out waiting for receiver E2EE handshake");
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return this.aesKey;
  }

  private async runSendLoop(): Promise<void> {
    try {
      const aesKey = await this.waitForAesKey();

      // Send manifest so receiver knows all files and responds with RESUME_STATE
      const manifest: TransferFileMeta[] = this.files.map((f) => ({
        fileId: f.fileId,
        name: f.name,
        relativePath: f.relativePath,
        extension: f.extension,
        size: f.size,
        mimeType: f.mimeType,
      }));

      const resumePromise = new Promise<ResumeStatePayload>((resolve) => {
        this.resumeWaiter = resolve;
      });
      this.sendRaw(
        encodeJsonPacket(PacketType.MANIFEST, 0, 0, { files: manifest })
      );

      const resumeState = await resumePromise;
      const startFileIdx = Math.max(0, resumeState.fileIndex);

      // Account for skipped bytes on resume
      let skippedBytes = 0;
      for (let i = 0; i < startFileIdx && i < this.files.length; i++) {
        skippedBytes += this.files[i]!.size;
      }
      skippedBytes += resumeState.byteOffset || 0;
      if (skippedBytes > 0) {
        this.speedTracker.addBytes(skippedBytes);
      }

      this.callbacks.onStatusChange("transferring");

      for (let i = startFileIdx; i < this.files.length; i++) {
        if (this.isCancelled) return;
        if (this.verifiedFiles.has(i)) continue;

        const entry = this.files[i]!;
        const initialOffset = i === startFileIdx ? resumeState.byteOffset : 0;
        const initialChunkIdx = i === startFileIdx ? resumeState.chunkIndex : 0;

        await this.sendSingleFile(
          i,
          entry,
          aesKey,
          initialOffset,
          initialChunkIdx
        );
      }

      if (this.isCancelled) return;

      const ackPromise = new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 5000);
        this.completeAckWaiter = () => {
          clearTimeout(timeout);
          resolve();
        };
      });
      this.sendRaw(
        encodeJsonPacket(PacketType.TRANSFER_COMPLETE, 0, 0, {
          totalFiles: this.files.length,
        })
      );
      await ackPromise;

      this.isCompleted = true;
      const metrics = this.speedTracker.getMetrics(this.totalTransferBytes);
      this.callbacks.onStatusChange("completed");
      this.callbacks.onComplete({
        totalBytes: this.totalTransferBytes,
        durationSeconds: metrics.elapsedSeconds,
        averageSpeedBps: metrics.averageSpeedBps,
        connectionMode: this.currentMode,
      });

      await this.signaling.clearSignalingData().catch(() => {});
      this.dispose();
    } catch (err) {
      if (!this.isCancelled) {
        this.callbacks.onStatusChange("failed");
        this.callbacks.onError(
          err instanceof Error ? err : new Error("P2P transfer failed"),
          true
        );
      }
    }
  }

  private async sendSingleFile(
    fileIndex: number,
    entry: SelectedFileEntry,
    aesKey: CryptoKey,
    startOffset: number,
    startChunkIndex: number
  ): Promise<void> {
    const noncePrefix = randomBytes(4);
    const hasher = await createIncrementalSha256();

    // If resuming mid-file, feed [0..startOffset] into incremental SHA-256 so final hash covers whole file
    if (startOffset > 0) {
      let hashOff = 0;
      while (hashOff < startOffset) {
        const end = Math.min(hashOff + 2 * 1024 * 1024, startOffset);
        const buf = await entry.file.slice(hashOff, end).arrayBuffer();
        hasher.update(new Uint8Array(buf));
        hashOff = end;
      }
    }

    const startPayload: FileStartPayload = {
      fileIndex,
      fileId: entry.fileId,
      name: entry.name,
      relativePath: entry.relativePath,
      size: entry.size,
      mimeType: entry.mimeType,
      noncePrefixB64: toBase64Url(noncePrefix),
      resumeByteOffset: startOffset,
      resumeChunkIndex: startChunkIndex,
    };

    this.sendRaw(
      encodeJsonPacket(PacketType.FILE_START, fileIndex, 0, startPayload)
    );

    let offset = startOffset;
    let chunkIndex = startChunkIndex;

    while (offset < entry.size) {
      if (this.isCancelled) return;

      while (this.isPaused) {
        if (this.isCancelled) return;
        await new Promise((r) => setTimeout(r, 150));
      }

      // Wait if DataChannel temporarily disconnected during ICE restart
      while (!this.dc || this.dc.readyState !== "open") {
        if (this.isCancelled) return;
        await new Promise((r) => setTimeout(r, 200));
      }

      await waitForDataChannelDrain(this.dc);

      const chunkSize = this.chunkController?.getChunkSize() ?? 64 * 1024;
      const end = Math.min(offset + chunkSize, entry.size);
      const rawBuf = await entry.file.slice(offset, end).arrayBuffer();
      const plainBytes = new Uint8Array(rawBuf);

      hasher.update(plainBytes);

      const { iv, ciphertext } = await encryptChunk({
        aesKey,
        plaintext: plainBytes,
        noncePrefix,
        transferId: this.transferId,
        fileIndex,
        chunkIndex,
      });

      const payload = new Uint8Array(iv.length + ciphertext.length);
      payload.set(iv, 0);
      payload.set(ciphertext, iv.length);

      this.sendRaw(
        encodePacket(PacketType.CHUNK, fileIndex, chunkIndex, payload)
      );

      const bytesSent = plainBytes.byteLength;
      this.speedTracker.addBytes(bytesSent);
      const adaptiveSize =
        this.chunkController?.recordBytesSent(bytesSent, this.lastRttMs) ??
        chunkSize;

      offset = end;
      chunkIndex++;

      this.emitProgress(fileIndex, entry.name, adaptiveSize);
    }

    const finalSha256 = hasher.digestHex();
    const verifiedPromise = new Promise<void>((resolve, reject) => {
      this.fileVerifiedWaiters.set(fileIndex, { resolve, reject });
    });

    this.callbacks.onStatusChange("verifying");
    this.sendRaw(
      encodeJsonPacket(PacketType.FILE_END, fileIndex, chunkIndex, {
        fileIndex,
        sha256: finalSha256,
        totalChunks: chunkIndex,
      } satisfies FileEndPayload)
    );

    await verifiedPromise;
    if (fileIndex < this.files.length - 1) {
      this.callbacks.onStatusChange("transferring");
    }
  }

  private sendRaw(buf: ArrayBuffer): void {
    if (this.dc && this.dc.readyState === "open") {
      this.dc.send(buf);
    }
  }

  private emitProgress(
    fileIndex: number,
    fileName: string,
    chunkSize: number
  ): void {
    const m = this.speedTracker.getMetrics(this.totalTransferBytes);
    const pct =
      this.totalTransferBytes > 0
        ? Math.min(100, (m.bytesTransferred / this.totalTransferBytes) * 100)
        : 100;
    this.callbacks.onProgress({
      bytesTransferred: m.bytesTransferred,
      totalBytes: this.totalTransferBytes,
      percentage: pct,
      currentSpeedBps: m.currentSpeedBps,
      averageSpeedBps: m.averageSpeedBps,
      remainingBytes: Math.max(0, this.totalTransferBytes - m.bytesTransferred),
      estimatedSecondsRemaining: m.estimatedSecondsRemaining,
      elapsedSeconds: m.elapsedSeconds,
      currentFileIndex: fileIndex,
      currentFileName: fileName,
      currentChunkSize: chunkSize,
      rttMs: this.lastRttMs,
      packetLossRate: this.lastPacketLoss,
      candidateType: this.lastCandidateType,
      connectionMode: this.currentMode,
    });
  }

  private startTelemetryPolling(): void {
    if (this.statsInterval) clearInterval(this.statsInterval);
    this.statsInterval = setInterval(() => {
      void this.refreshTelemetry();
    }, 2000);
  }

  private async refreshTelemetry(): Promise<void> {
    if (!this.pc) return;
    const telemetry = await inspectPeerConnectionStats(this.pc);
    if (!telemetry) return;

    this.lastRttMs = telemetry.rttMs;
    this.lastPacketLoss = telemetry.packetLossRate;
    this.lastCandidateType = telemetry.candidateType;

    if (telemetry.connectionMode !== this.currentMode && telemetry.connectionMode !== "pending") {
      this.currentMode = telemetry.connectionMode;
      this.callbacks.onConnectionModeChange(this.currentMode);
      if (!this.sendingStarted) {
        if (telemetry.candidateType === "relay") {
          this.callbacks.onStatusChange("turn_relay_established");
        } else {
          this.callbacks.onStatusChange("direct_connection_established");
        }
      }
    }
  }

  pause(): void {
    this.isPaused = true;
    this.speedTracker.setPaused(true);
    this.sendRaw(encodeJsonPacket(PacketType.PAUSE, 0, 0, {}));
    this.callbacks.onStatusChange("paused");
  }

  resume(): void {
    this.isPaused = false;
    this.speedTracker.setPaused(false);
    this.sendRaw(encodeJsonPacket(PacketType.RESUME, 0, 0, {}));
    this.callbacks.onStatusChange("transferring");
  }

  cancel(): void {
    this.isCancelled = true;
    this.sendRaw(encodeJsonPacket(PacketType.CANCEL, 0, 0, {}));
    this.callbacks.onStatusChange("cancelled");
    this.dispose();
  }

  private cleanupPeer(): void {
    this.clearConnectTimeout();
    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
  }

  dispose(): void {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    this.cleanupPeer();
    this.signaling.dispose();
  }
}

export class P2PReceiverEngine {
  private readonly transferId: string;
  private readonly receiverUid: string;
  private readonly password?: string;
  private readonly passwordSalt?: string;
  private readonly directoryHandle?: FileSystemDirectoryHandle | null;
  private readonly callbacks: P2PEngineCallbacks;

  private signaling: SignalingManager;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private keyPair: CryptoKeyPair | null = null;
  private aesKey: CryptoKey | null = null;
  private speedTracker = new SpeedTracker();
  private statsInterval: ReturnType<typeof setInterval> | null = null;

  private manifest: TransferFileMeta[] = [];
  private totalTransferBytes = 0;
  private currentFileIndex = 0;
  private currentChunkIndex = 0;
  private currentFileBytes = 0;
  private currentSink: StreamingFileSink | null = null;
  private currentHasher: IncrementalHasher | null = null;
  private currentFileMeta: TransferFileMeta | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  private isPaused = false;
  private isCancelled = false;
  private isCompleted = false;
  private currentMode: ConnectionMode = "pending";
  private lastRttMs: number | null = null;
  private lastPacketLoss: number | null = null;
  private lastCandidateType: TransferProgressMetrics["candidateType"] = null;
  private lastOfferUpdatedAt = 0;

  constructor(params: {
    transferId: string;
    receiverUid: string;
    password?: string;
    passwordSalt?: string;
    directoryHandle?: FileSystemDirectoryHandle | null;
    callbacks: P2PEngineCallbacks;
  }) {
    this.transferId = params.transferId;
    this.receiverUid = params.receiverUid;
    this.password = params.password;
    this.passwordSalt = params.passwordSalt;
    this.directoryHandle = params.directoryHandle;
    this.callbacks = params.callbacks;
    this.signaling = new SignalingManager(params.transferId);
  }

  async start(): Promise<void> {
    this.callbacks.onStatusChange("connecting");
    await this.signaling.setPresence("receiver", this.receiverUid, true);

    this.keyPair = await generateEcdhKeyPair();
    const pubB64 = await exportPublicKeyBase64(this.keyPair.publicKey);
    await this.signaling.publishReceiverPublicKey(this.receiverUid, pubB64);

    this.signaling.onSenderPublicKey(async (senderPubB64) => {
      if (!this.keyPair || this.aesKey) return;
      try {
        const senderPub = await importPublicKeyBase64(senderPubB64);
        const { aesKey, sasCode } = await deriveP2PSessionKey({
          privateKey: this.keyPair.privateKey,
          peerPublicKey: senderPub,
          transferId: this.transferId,
          password: this.password,
          passwordSalt: this.passwordSalt,
        });
        this.aesKey = aesKey;
        this.callbacks.onSasCode?.(sasCode);
      } catch (err) {
        this.callbacks.onError(
          err instanceof Error ? err : new Error("Key derivation failed"),
          true
        );
      }
    });

    const turnCreds = await fetchTurnCredentials(this.transferId);
    const iceServers =
      turnCreds.iceServers.length > 0
        ? turnCreds.iceServers
        : getDefaultStunConfig();

    const pc = new RTCPeerConnection({
      iceServers,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    this.pc = pc;

    pc.ondatachannel = (ev) => {
      this.dc = ev.channel;
      this.dc.binaryType = "arraybuffer";
      this.attachDataChannel(this.dc);
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void this.signaling.pushIceCandidate(
          "receiver",
          this.receiverUid,
          ev.candidate.toJSON()
        );
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.isCancelled || this.isCompleted) return;
      if (pc.iceConnectionState === "disconnected") {
        this.callbacks.onStatusChange("reconnecting");
      } else if (pc.iceConnectionState === "failed") {
        this.callbacks.onStatusChange("reconnecting", "Waiting for sender ICE restart / TURN relay");
      } else if (
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed"
      ) {
        void this.refreshTelemetry();
      }
    };

    this.signaling.onOffer(async (offer) => {
      if (!this.pc || offer.updatedAt <= this.lastOfferUpdatedAt) return;
      this.lastOfferUpdatedAt = offer.updatedAt;
      try {
        await this.pc.setRemoteDescription({
          type: offer.type,
          sdp: offer.sdp,
        });
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        await this.signaling.publishAnswer(answer, this.receiverUid);
      } catch (err) {
        this.callbacks.onError(
          err instanceof Error ? err : new Error("Failed to answer WebRTC offer"),
          true
        );
      }
    });

    this.signaling.onRemoteIceCandidates("sender", "sender", async (candidate) => {
      if (!this.pc || this.pc.signalingState === "closed") return;
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // ignore early candidate
      }
    });

    this.startTelemetryPolling();
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    dc.onopen = () => {
      void this.refreshTelemetry();
    };

    dc.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      this.writeQueue = this.writeQueue
        .then(() => this.processPacket(ev.data as ArrayBuffer))
        .catch((err) => {
          this.callbacks.onStatusChange("failed");
          this.callbacks.onError(
            err instanceof Error ? err : new Error("Packet processing error"),
            true
          );
        });
    };

    dc.onclose = () => {
      if (!this.isCancelled && !this.isCompleted) {
        this.callbacks.onStatusChange("reconnecting", "Waiting for sender reconnect");
      }
    };
  }

  private async processPacket(buf: ArrayBuffer): Promise<void> {
    if (this.isCancelled) return;
    const pkt = decodePacket(buf);

    switch (pkt.type) {
      case PacketType.MANIFEST: {
        const data = decodeJsonPayload<{ files: TransferFileMeta[] }>(pkt.payload);
        this.manifest = data.files;
        this.totalTransferBytes = this.manifest.reduce((s, f) => s + f.size, 0);

        const saved = loadDirectResumeCheckpoint(this.transferId);
        // If we already have an active in-session sink open (ICE restart), resume exact byte offset;
        // otherwise resume from the last completed file checkpoint.
        const resumePayload: ResumeStatePayload = this.currentSink
          ? {
              fileIndex: this.currentFileIndex,
              byteOffset: this.currentFileBytes,
              chunkIndex: this.currentChunkIndex,
            }
          : saved
          ? {
              fileIndex: saved.fileIndex,
              byteOffset: 0,
              chunkIndex: 0,
            }
          : { fileIndex: 0, byteOffset: 0, chunkIndex: 0 };

        if (resumePayload.fileIndex > 0 && this.speedTracker.getMetrics(this.totalTransferBytes).bytesTransferred === 0) {
          let skipped = 0;
          for (let i = 0; i < resumePayload.fileIndex && i < this.manifest.length; i++) {
            skipped += this.manifest[i]!.size;
          }
          if (skipped > 0) this.speedTracker.addBytes(skipped);
        }

        this.dc?.send(
          encodeJsonPacket(PacketType.RESUME_STATE, 0, 0, resumePayload)
        );
        this.callbacks.onStatusChange("transferring");
        break;
      }

      case PacketType.FILE_START: {
        const info = decodeJsonPayload<FileStartPayload>(pkt.payload);
        // If we already have an open sink for this file (from ICE restart), keep appending
        if (!this.currentSink || this.currentFileIndex !== info.fileIndex) {
          this.currentFileIndex = info.fileIndex;
          this.currentChunkIndex = info.resumeChunkIndex || 0;
          this.currentFileBytes = info.resumeByteOffset || 0;
          this.currentFileMeta = {
            fileId: info.fileId,
            name: info.name,
            relativePath: info.relativePath,
            extension: info.name.split(".").pop()?.toLowerCase() || "",
            size: info.size,
            mimeType: info.mimeType,
          };
          this.currentSink = await createStreamingFileSink({
            transferId: this.transferId,
            relativePath: info.relativePath,
            mimeType: info.mimeType,
            directoryHandle: this.directoryHandle,
          });
          this.currentHasher = await createIncrementalSha256();
        }
        break;
      }

      case PacketType.CHUNK: {
        if (!this.aesKey || !this.currentSink || !this.currentHasher) {
          throw new Error("Received file chunk before E2EE session initialization");
        }
        // Duplicate chunk guard (on reconnect replay)
        if (pkt.chunkIndex < this.currentChunkIndex) {
          return;
        }
        if (pkt.payload.byteLength < 12 + 16) {
          throw new Error("Corrupted encrypted chunk payload");
        }
        const iv = pkt.payload.subarray(0, 12);
        const ciphertext = pkt.payload.subarray(12);
        const plain = await decryptChunk({
          aesKey: this.aesKey,
          ciphertext,
          iv,
          transferId: this.transferId,
          fileIndex: pkt.fileIndex,
          chunkIndex: pkt.chunkIndex,
        });

        this.currentHasher.update(plain);
        await this.currentSink.writeChunk(plain);
        this.currentChunkIndex = pkt.chunkIndex + 1;
        this.currentFileBytes += plain.byteLength;
        this.speedTracker.addBytes(plain.byteLength);

        this.emitProgress(plain.byteLength);
        break;
      }

      case PacketType.FILE_END: {
        const info = decodeJsonPayload<FileEndPayload>(pkt.payload);
        this.callbacks.onStatusChange("verifying");

        if (!this.currentHasher || !this.currentSink || !this.currentFileMeta) {
          throw new Error("Unexpected FILE_END without active file");
        }

        const actualHash = this.currentHasher.digestHex();
        if (!constantTimeEqualHex(actualHash, info.sha256)) {
          await this.currentSink.abort();
          this.currentSink = null;
          this.currentHasher = null;
          this.dc?.send(
            encodeJsonPacket(PacketType.FILE_FAILED, info.fileIndex, 0, {
              reason: "SHA-256 verification failed",
            })
          );
          throw new Error(
            `Integrity verification failed for ${this.currentFileMeta.name}`
          );
        }

        const finalized = await this.currentSink.finalize();
        this.callbacks.onFileReceived?.({
          fileIndex: info.fileIndex,
          meta: { ...this.currentFileMeta, sha256: actualHash },
          file: finalized.file,
          savedToDiskPath: finalized.savedToDiskPath,
          sha256Verified: true,
        });

        this.currentSink = null;
        this.currentHasher = null;

        saveDirectResumeCheckpoint({
          transferId: this.transferId,
          fileIndex: info.fileIndex + 1,
          chunkIndex: 0,
          byteOffset: 0,
          updatedAt: Date.now(),
        });

        this.dc?.send(
          encodeJsonPacket(PacketType.FILE_VERIFIED, info.fileIndex, 0, {
            sha256: actualHash,
          })
        );
        if (info.fileIndex < this.manifest.length - 1) {
          this.callbacks.onStatusChange("transferring");
        }
        break;
      }

      case PacketType.PAUSE: {
        this.isPaused = true;
        this.speedTracker.setPaused(true);
        this.callbacks.onStatusChange("paused");
        break;
      }

      case PacketType.RESUME: {
        this.isPaused = false;
        this.speedTracker.setPaused(false);
        this.callbacks.onStatusChange("transferring");
        break;
      }

      case PacketType.CANCEL: {
        this.isCancelled = true;
        await this.currentSink?.abort();
        this.callbacks.onStatusChange("cancelled");
        this.dispose();
        break;
      }

      case PacketType.TRANSFER_COMPLETE: {
        this.dc?.send(
          encodeJsonPacket(PacketType.TRANSFER_COMPLETE, 0, 0, { ok: true })
        );
        this.isCompleted = true;
        clearDirectResumeCheckpoint(this.transferId);
        const m = this.speedTracker.getMetrics(this.totalTransferBytes);
        this.callbacks.onStatusChange("completed");
        this.callbacks.onComplete({
          totalBytes: this.totalTransferBytes,
          durationSeconds: m.elapsedSeconds,
          averageSpeedBps: m.averageSpeedBps,
          connectionMode: this.currentMode,
        });
        this.dispose();
        break;
      }
    }
  }

  private emitProgress(lastChunkSize: number): void {
    const m = this.speedTracker.getMetrics(this.totalTransferBytes);
    const pct =
      this.totalTransferBytes > 0
        ? Math.min(100, (m.bytesTransferred / this.totalTransferBytes) * 100)
        : 100;
    this.callbacks.onProgress({
      bytesTransferred: m.bytesTransferred,
      totalBytes: this.totalTransferBytes,
      percentage: pct,
      currentSpeedBps: m.currentSpeedBps,
      averageSpeedBps: m.averageSpeedBps,
      remainingBytes: Math.max(0, this.totalTransferBytes - m.bytesTransferred),
      estimatedSecondsRemaining: m.estimatedSecondsRemaining,
      elapsedSeconds: m.elapsedSeconds,
      currentFileIndex: this.currentFileIndex,
      currentFileName: this.currentFileMeta?.name || "",
      currentChunkSize: lastChunkSize,
      rttMs: this.lastRttMs,
      packetLossRate: this.lastPacketLoss,
      candidateType: this.lastCandidateType,
      connectionMode: this.currentMode,
    });
  }

  private startTelemetryPolling(): void {
    if (this.statsInterval) clearInterval(this.statsInterval);
    this.statsInterval = setInterval(() => {
      void this.refreshTelemetry();
    }, 2000);
  }

  private async refreshTelemetry(): Promise<void> {
    if (!this.pc) return;
    const telemetry = await inspectPeerConnectionStats(this.pc);
    if (!telemetry) return;

    this.lastRttMs = telemetry.rttMs;
    this.lastPacketLoss = telemetry.packetLossRate;
    this.lastCandidateType = telemetry.candidateType;

    if (telemetry.connectionMode !== this.currentMode && telemetry.connectionMode !== "pending") {
      this.currentMode = telemetry.connectionMode;
      this.callbacks.onConnectionModeChange(this.currentMode);
    }
  }

  pause(): void {
    this.isPaused = true;
    this.speedTracker.setPaused(true);
    this.dc?.send(encodeJsonPacket(PacketType.PAUSE, 0, 0, {}));
    this.callbacks.onStatusChange("paused");
  }

  resume(): void {
    this.isPaused = false;
    this.speedTracker.setPaused(false);
    this.dc?.send(encodeJsonPacket(PacketType.RESUME, 0, 0, {}));
    this.callbacks.onStatusChange("transferring");
  }

  cancel(): void {
    this.isCancelled = true;
    this.dc?.send(encodeJsonPacket(PacketType.CANCEL, 0, 0, {}));
    void this.currentSink?.abort();
    this.callbacks.onStatusChange("cancelled");
    this.dispose();
  }

  dispose(): void {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.dc = null;
    this.pc = null;
    this.signaling.dispose();
  }
}
