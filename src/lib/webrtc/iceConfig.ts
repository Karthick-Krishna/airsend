"use client";

import type {
  ConnectionMode,
  IceCandidateKind,
  IceServerConfig,
  TurnCredentialsResponse,
} from "@/types/transfer";
import { getIdToken } from "@/lib/auth/authService";

const DEFAULT_STUN_SERVERS: string[] = (
  process.env.NEXT_PUBLIC_STUN_URLS ||
  "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302,stun:stun.cloudflare.com:3478"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

export function getDefaultStunConfig(): IceServerConfig[] {
  return [{ urls: DEFAULT_STUN_SERVERS }];
}

/**
 * Fetch temporary, time-limited HMAC-authenticated TURN credentials from the server.
 * Never embeds permanent TURN credentials in frontend code.
 */
export async function fetchTurnCredentials(
  transferId: string
): Promise<TurnCredentialsResponse> {
  const endpoint =
    process.env.NEXT_PUBLIC_TURN_USERNAME_ENDPOINT || "/api/turn/credentials";
  try {
    const token = await getIdToken();
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ transferId }),
    });
    if (!res.ok) {
      throw new Error(`TURN endpoint returned ${res.status}`);
    }
    return (await res.json()) as TurnCredentialsResponse;
  } catch {
    return {
      iceServers: getDefaultStunConfig(),
      ttl: 0,
      expiresAt: Date.now() + 3600_000,
      hasTurn: false,
    };
  }
}

export interface WebRtcConnectionTelemetry {
  candidateType: IceCandidateKind;
  connectionMode: ConnectionMode;
  rttMs: number | null;
  packetLossRate: number | null;
  relayProtocol: string | null;
  bytesSent: number;
  bytesReceived: number;
}

/**
 * Inspect RTCPeerConnection.getStats() to determine the actual nominated ICE candidate pair
 * (host, srflx, prflx, or relay), transport protocol, RTT, and packet loss.
 */
export async function inspectPeerConnectionStats(
  pc: RTCPeerConnection
): Promise<WebRtcConnectionTelemetry | null> {
  try {
    const stats = await pc.getStats();
    let activePair: {
      localCandidateId?: string;
      remoteCandidateId?: string;
      currentRoundTripTime?: number;
      bytesSent?: number;
      bytesReceived?: number;
      state?: string;
      nominated?: boolean;
    } | null = null;

    const candidates = new Map<
      string,
      {
        candidateType?: string;
        protocol?: string;
        relayProtocol?: string;
      }
    >();

    let packetsLost = 0;
    let packetsReceived = 0;

    stats.forEach((report) => {
      if (report.type === "local-candidate" || report.type === "remote-candidate") {
        const c = report as unknown as {
          candidateType?: string;
          protocol?: string;
          relayProtocol?: string;
        };
        candidates.set(report.id, c);
      } else if (report.type === "candidate-pair") {
        const pair = report as unknown as {
          localCandidateId?: string;
          remoteCandidateId?: string;
          currentRoundTripTime?: number;
          bytesSent?: number;
          bytesReceived?: number;
          state?: string;
          nominated?: boolean;
        };
        if (pair.state === "succeeded" && (pair.nominated || !activePair)) {
          activePair = pair;
        }
      } else if (report.type === "transport") {
        const tr = report as unknown as { selectedCandidatePairId?: string };
        if (tr.selectedCandidatePairId) {
          const selected = stats.get(tr.selectedCandidatePairId);
          if (selected) {
            activePair = selected as unknown as typeof activePair;
          }
        }
      } else if (report.type === "inbound-rtp") {
        const rtp = report as unknown as {
          packetsLost?: number;
          packetsReceived?: number;
        };
        packetsLost += rtp.packetsLost || 0;
        packetsReceived += rtp.packetsReceived || 0;
      }
    });

    if (!activePair) return null;

    const pair = activePair as {
      localCandidateId?: string;
      remoteCandidateId?: string;
      currentRoundTripTime?: number;
      bytesSent?: number;
      bytesReceived?: number;
    };

    const local = pair.localCandidateId
      ? candidates.get(pair.localCandidateId)
      : undefined;
    const remote = pair.remoteCandidateId
      ? candidates.get(pair.remoteCandidateId)
      : undefined;

    const localType = (local?.candidateType || "unknown") as IceCandidateKind;
    const remoteType = (remote?.candidateType || "unknown") as IceCandidateKind;

    // If either side uses relay, traffic traverses TURN relay
    const effectiveType: IceCandidateKind =
      localType === "relay" || remoteType === "relay"
        ? "relay"
        : localType !== "unknown"
        ? localType
        : remoteType;

    const relayProto = (
      local?.relayProtocol ||
      remote?.relayProtocol ||
      local?.protocol ||
      "udp"
    ).toLowerCase();

    let connectionMode: ConnectionMode = "pending";
    if (effectiveType === "host") connectionMode = "p2p_host";
    else if (effectiveType === "srflx") connectionMode = "p2p_srflx";
    else if (effectiveType === "prflx") connectionMode = "p2p_prflx";
    else if (effectiveType === "relay") {
      if (relayProto === "tls") connectionMode = "turn_tls";
      else if (relayProto === "tcp") connectionMode = "turn_tcp";
      else connectionMode = "turn_udp";
    }

    const totalPackets = packetsLost + packetsReceived;
    const packetLossRate =
      totalPackets > 0 ? Math.max(0, packetsLost / totalPackets) : null;

    return {
      candidateType: effectiveType,
      connectionMode,
      rttMs:
        typeof pair.currentRoundTripTime === "number"
          ? Math.round(pair.currentRoundTripTime * 1000)
          : null,
      packetLossRate,
      relayProtocol: effectiveType === "relay" ? relayProto : null,
      bytesSent: pair.bytesSent || 0,
      bytesReceived: pair.bytesReceived || 0,
    };
  } catch {
    return null;
  }
}
