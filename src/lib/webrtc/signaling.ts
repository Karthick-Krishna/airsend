"use client";

import {
  ref,
  set,
  push,
  onValue,
  onChildAdded,
  onDisconnect,
  remove,
  type Unsubscribe,
} from "firebase/database";
import { getFirebaseRtdb } from "@/lib/firebase/client";

export interface SignalSessionDesc {
  type: RTCSdpType;
  sdp: string;
  receiverUid?: string;
  updatedAt: number;
}

export interface SignalIceCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  timestamp: number;
}

export class SignalingManager {
  private readonly transferId: string;
  private readonly unsubscribers: Unsubscribe[] = [];

  constructor(transferId: string) {
    this.transferId = transferId;
  }

  private baseRef(subpath: string) {
    const rtdb = getFirebaseRtdb();
    return ref(rtdb, `signaling/${this.transferId}/${subpath}`);
  }

  async setPresence(
    role: "sender" | "receiver",
    uid: string,
    online: boolean
  ): Promise<void> {
    const path =
      role === "sender" ? "senderPresence" : `receiverPresence/${uid}`;
    const presenceRef = this.baseRef(path);
    if (online) {
      await onDisconnect(presenceRef).set({
        online: false,
        lastSeen: Date.now(),
      });
    }
    await set(presenceRef, {
      online,
      lastSeen: Date.now(),
    });
  }

  async publishSenderPublicKey(publicKeyB64: string): Promise<void> {
    await set(this.baseRef("keyExchange/senderPublicKey"), publicKeyB64);
  }

  async publishReceiverPublicKey(
    receiverUid: string,
    publicKeyB64: string
  ): Promise<void> {
    await set(
      this.baseRef(`keyExchange/receivers/${receiverUid}/publicKey`),
      publicKeyB64
    );
  }

  async publishWrappedCloudKey(
    receiverUid: string,
    wrappedKey: string
  ): Promise<void> {
    await set(
      this.baseRef(`keyExchange/receivers/${receiverUid}/wrappedCloudKey`),
      wrappedKey
    );
  }

  onSenderPublicKey(cb: (key: string) => void): () => void {
    const unsub = onValue(
      this.baseRef("keyExchange/senderPublicKey"),
      (snap) => {
        const val = snap.val();
        if (typeof val === "string" && val.length > 0) cb(val);
      }
    );
    this.unsubscribers.push(unsub);
    return unsub;
  }

  onReceiverPublicKey(
    receiverUid: string,
    cb: (key: string) => void
  ): () => void {
    const unsub = onValue(
      this.baseRef(`keyExchange/receivers/${receiverUid}/publicKey`),
      (snap) => {
        const val = snap.val();
        if (typeof val === "string" && val.length > 0) cb(val);
      }
    );
    this.unsubscribers.push(unsub);
    return unsub;
  }

  onWrappedCloudKey(
    receiverUid: string,
    cb: (wrappedKey: string) => void
  ): () => void {
    const unsub = onValue(
      this.baseRef(`keyExchange/receivers/${receiverUid}/wrappedCloudKey`),
      (snap) => {
        const val = snap.val();
        if (typeof val === "string" && val.length > 0) cb(val);
      }
    );
    this.unsubscribers.push(unsub);
    return unsub;
  }

  async publishOffer(offer: RTCSessionDescriptionInit): Promise<void> {
    if (!offer.sdp || !offer.type) return;
    await set(this.baseRef("offer"), {
      type: offer.type,
      sdp: offer.sdp,
      updatedAt: Date.now(),
    } satisfies SignalSessionDesc);
  }

  onOffer(cb: (offer: SignalSessionDesc) => void): () => void {
    const unsub = onValue(this.baseRef("offer"), (snap) => {
      const val = snap.val() as SignalSessionDesc | null;
      if (val?.sdp && val?.type) cb(val);
    });
    this.unsubscribers.push(unsub);
    return unsub;
  }

  async publishAnswer(
    answer: RTCSessionDescriptionInit,
    receiverUid: string
  ): Promise<void> {
    if (!answer.sdp || !answer.type) return;
    await set(this.baseRef("answer"), {
      type: answer.type,
      sdp: answer.sdp,
      receiverUid,
      updatedAt: Date.now(),
    } satisfies SignalIceCandidate | SignalSessionDesc);
  }

  onAnswer(cb: (answer: SignalSessionDesc) => void): () => void {
    const unsub = onValue(this.baseRef("answer"), (snap) => {
      const val = snap.val() as SignalSessionDesc | null;
      if (val?.sdp && val?.type) cb(val);
    });
    this.unsubscribers.push(unsub);
    return unsub;
  }

  async pushIceCandidate(
    role: "sender" | "receiver",
    uid: string,
    candidate: RTCIceCandidateInit
  ): Promise<void> {
    if (!candidate.candidate) return;
    const path =
      role === "sender"
        ? "iceCandidates/sender"
        : `iceCandidates/receiver/${uid}`;
    await push(this.baseRef(path), {
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid ?? null,
      sdpMLineIndex: candidate.sdpMLineIndex ?? null,
      timestamp: Date.now(),
    } satisfies SignalIceCandidate);
  }

  onRemoteIceCandidates(
    remoteRole: "sender" | "receiver",
    remoteUid: string,
    cb: (candidate: RTCIceCandidateInit) => void
  ): () => void {
    const path =
      remoteRole === "sender"
        ? "iceCandidates/sender"
        : `iceCandidates/receiver/${remoteUid}`;
    const unsub = onChildAdded(this.baseRef(path), (snap) => {
      const val = snap.val() as SignalIceCandidate | null;
      if (val?.candidate) {
        cb({
          candidate: val.candidate,
          sdpMid: val.sdpMid,
          sdpMLineIndex: val.sdpMLineIndex,
        });
      }
    });
    this.unsubscribers.push(unsub);
    return unsub;
  }

  async updateConnectionStatus(
    state: string,
    updatedBy: string
  ): Promise<void> {
    await set(this.baseRef("connectionStatus"), {
      state,
      updatedBy,
      updatedAt: Date.now(),
    });
  }

  async clearSignalingData(): Promise<void> {
    await Promise.allSettled([
      remove(this.baseRef("offer")),
      remove(this.baseRef("answer")),
      remove(this.baseRef("iceCandidates")),
    ]);
  }

  dispose(): void {
    while (this.unsubscribers.length > 0) {
      const unsub = this.unsubscribers.pop();
      try {
        unsub?.();
      } catch {
        // ignore
      }
    }
  }
}
