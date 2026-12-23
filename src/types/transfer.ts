export type TransferStatus =
  | "initializing"
  | "waiting_for_receiver"
  | "receiver_detected"
  | "awaiting_approval"
  | "connecting"
  | "direct_connection_established"
  | "turn_relay_established"
  | "cloud_upload"
  | "cloud_download"
  | "transferring"
  | "paused"
  | "reconnecting"
  | "verifying"
  | "completed"
  | "failed"
  | "expired"
  | "cancelled";

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  initializing: "Initializing",
  waiting_for_receiver: "Waiting for receiver",
  receiver_detected: "Receiver detected",
  awaiting_approval: "Awaiting approval",
  connecting: "Connecting",
  direct_connection_established: "Direct connection established",
  turn_relay_established: "TURN relay established",
  cloud_upload: "Cloud upload",
  cloud_download: "Cloud download",
  transferring: "Transferring",
  paused: "Paused",
  reconnecting: "Reconnecting",
  verifying: "Verifying",
  completed: "Completed",
  failed: "Failed",
  expired: "Expired",
  cancelled: "Cancelled",
};

export type TransferType = "p2p" | "cloud" | "hybrid";

export type ConnectionMode =
  | "pending"
  | "p2p_host"
  | "p2p_srflx"
  | "p2p_prflx"
  | "turn_udp"
  | "turn_tcp"
  | "turn_tls"
  | "cloud_storage";

export type IceCandidateKind = "host" | "srflx" | "prflx" | "relay" | "unknown";

export type CodeFormat = "numeric6" | "alphanumeric10";

export type ReceiverPolicy = "single" | "multi";

export type ReceiverStatus =
  | "pending_approval"
  | "approved"
  | "rejected"
  | "connecting"
  | "transferring"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled";

export interface TransferFileMeta {
  fileId: string;
  name: string;
  relativePath: string;
  extension: string;
  size: number;
  mimeType: string;
  sha256?: string;
  chunkSize?: number;
  totalParts?: number;
}

export interface TransferDocument {
  transferId: string;
  ownerUid: string;
  ownerDisplayName: string;
  ownerIsAnonymous: boolean;
  transferCodeHash: string;
  codeFormat: CodeFormat;
  transferType: TransferType;
  transferStatus: TransferStatus;
  createdAt: number;
  expiresAt: number;
  totalSize: number;
  totalFiles: number;
  files: TransferFileMeta[];
  encryptionVersion: string;
  receiverPolicy: ReceiverPolicy;
  maxReceivers: number;
  passwordProtected: boolean;
  passwordSalt?: string;
  storagePath?: string;
  connectionMode: ConnectionMode;
  authorizedReceiverUids: string[];
  approvedReceiverUids: string[];
  attemptCount: number;
  revokedAt?: number | null;
  completedAt?: number | null;
  averageSpeedBps?: number;
  bytesTransferred?: number;
  turnRelayUsed?: boolean;
}

export interface TransferReceiverDocument {
  receiverId: string;
  transferId: string;
  ownerUid: string;
  receiverUid: string;
  receiverDisplayName: string;
  receiverStatus: ReceiverStatus;
  acceptedAt: number;
  approvedAt?: number | null;
  completedAt?: number | null;
  bytesTransferred: number;
  connectionMode: ConnectionMode;
  sasVerified?: boolean;
}

export interface TransferEventDocument {
  eventId: string;
  transferId: string;
  ownerUid: string;
  eventType: string;
  timestamp: number;
  sanitizedMetadata: Record<string, string | number | boolean | null>;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string | null;
  photoURL: string | null;
  createdAt: number;
  accountStatus: "active" | "suspended";
  storageUsage: number;
  transferCount: number;
  role: "user" | "admin";
  isAnonymous: boolean;
  fcmTokens?: string[];
}

export interface SystemLimitsConfig {
  maxFileSizeBytesRegistered: number;
  maxFileSizeBytesGuest: number;
  maxTransferSizeBytesRegistered: number;
  maxTransferSizeBytesGuest: number;
  maxCloudStoragePerUserBytes: number;
  defaultExpiryMinutes: number;
  maxExpiryMinutes: number;
  maxCodeVerificationAttempts: number;
  turnRelayBandwidthLimitMbps: number;
  allowAnonymousGuests: boolean;
}

export const DEFAULT_SYSTEM_LIMITS: SystemLimitsConfig = {
  maxFileSizeBytesRegistered: 10 * 1024 * 1024 * 1024, // 10 GiB P2P / configured cloud limit
  maxFileSizeBytesGuest: 512 * 1024 * 1024, // 512 MiB for anonymous guests
  maxTransferSizeBytesRegistered: 25 * 1024 * 1024 * 1024, // 25 GiB
  maxTransferSizeBytesGuest: 1024 * 1024 * 1024, // 1 GiB
  maxCloudStoragePerUserBytes: 5 * 1024 * 1024 * 1024, // 5 GiB cloud quota
  defaultExpiryMinutes: 30,
  maxExpiryMinutes: 1440, // 24 hours
  maxCodeVerificationAttempts: 5,
  turnRelayBandwidthLimitMbps: 100,
  allowAnonymousGuests: true,
};

export interface TransferProgressMetrics {
  bytesTransferred: number;
  totalBytes: number;
  percentage: number;
  currentSpeedBps: number;
  averageSpeedBps: number;
  remainingBytes: number;
  estimatedSecondsRemaining: number | null;
  elapsedSeconds: number;
  currentFileIndex: number;
  currentFileName: string;
  currentChunkSize: number;
  rttMs: number | null;
  packetLossRate: number | null;
  candidateType: IceCandidateKind | null;
  connectionMode: ConnectionMode;
}

export interface SelectedFileEntry {
  fileId: string;
  file: File;
  name: string;
  relativePath: string;
  extension: string;
  size: number;
  mimeType: string;
  sha256?: string;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface TurnCredentialsResponse {
  iceServers: IceServerConfig[];
  ttl: number;
  expiresAt: number;
  hasTurn: boolean;
}
