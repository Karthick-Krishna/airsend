"use client";

import { getToken, onMessage } from "firebase/messaging";
import { doc, getDoc, updateDoc, arrayUnion } from "firebase/firestore";
import { getFirebaseDb, getFirebaseMessagingClient } from "@/lib/firebase/client";

export async function requestPushNotifications(uid: string): Promise<string | null> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return null;
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return null;
  }

  const messaging = await getFirebaseMessagingClient();
  const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY;
  if (!messaging || !vapidKey) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
    const token = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
    if (token) {
      const db = getFirebaseDb();
      const userRef = doc(db, "users", uid);
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        await updateDoc(userRef, {
          fcmTokens: arrayUnion(token),
        });
      }
    }
    return token || null;
  } catch {
    return null;
  }
}

export async function subscribeForegroundNotifications(
  onNotify: (title: string, body: string) => void
): Promise<() => void> {
  const messaging = await getFirebaseMessagingClient();
  if (!messaging) return () => {};
  return onMessage(messaging, (payload) => {
    const title = payload.notification?.title || "AirSend";
    const body = payload.notification?.body || "Transfer update";
    onNotify(title, body);
  });
}

export function showLocalNotification(title: string, body: string): void {
  if (
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted" &&
    document.visibilityState === "hidden"
  ) {
    try {
      new Notification(title, { body, icon: "/icon-192.png" });
    } catch {
      // Ignore on browsers disallowing direct Notification construction
    }
  }
}
