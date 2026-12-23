"use client";

import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  connectAuthEmulator,
  type Auth,
} from "firebase/auth";
import {
  getFirestore,
  connectFirestoreEmulator,
  type Firestore,
} from "firebase/firestore";
import {
  getDatabase,
  connectDatabaseEmulator,
  type Database,
} from "firebase/database";
import {
  getStorage,
  connectStorageEmulator,
  type FirebaseStorage,
} from "firebase/storage";
import {
  getMessaging,
  isSupported as isMessagingSupported,
  type Messaging,
} from "firebase/messaging";
import {
  getAnalytics,
  isSupported as isAnalyticsSupported,
  type Analytics,
} from "firebase/analytics";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  databaseURL: process.env.NEXT_PUBLIC_FIREBASE_DATABASE_URL,
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
};

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.projectId &&
      firebaseConfig.appId
  );
}

let emulatorsConnected = false;

function getClientApp(): FirebaseApp {
  if (!isFirebaseConfigured()) {
    throw new Error(
      "Firebase client environment variables are not configured. Check .env.local against .env.example."
    );
  }
  return getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
}

export function getFirebaseAuth(): Auth {
  const app = getClientApp();
  const auth = getAuth(app);
  maybeConnectEmulators({ auth });
  return auth;
}

export function getFirebaseDb(): Firestore {
  const app = getClientApp();
  const db = getFirestore(app);
  maybeConnectEmulators({ db });
  return db;
}

export function getFirebaseRtdb(): Database {
  const app = getClientApp();
  const rtdb = getDatabase(app);
  maybeConnectEmulators({ rtdb });
  return rtdb;
}

export function getFirebaseStorage(): FirebaseStorage {
  const app = getClientApp();
  const storage = getStorage(app);
  maybeConnectEmulators({ storage });
  return storage;
}

export async function getFirebaseMessagingClient(): Promise<Messaging | null> {
  if (typeof window === "undefined" || !isFirebaseConfigured()) return null;
  const supported = await isMessagingSupported().catch(() => false);
  if (!supported) return null;
  return getMessaging(getClientApp());
}

export async function getFirebaseAnalyticsClient(): Promise<Analytics | null> {
  if (
    typeof window === "undefined" ||
    !isFirebaseConfigured() ||
    !firebaseConfig.measurementId
  ) {
    return null;
  }
  const supported = await isAnalyticsSupported().catch(() => false);
  if (!supported) return null;
  return getAnalytics(getClientApp());
}

function maybeConnectEmulators(services: {
  auth?: Auth;
  db?: Firestore;
  rtdb?: Database;
  storage?: FirebaseStorage;
}): void {
  if (
    emulatorsConnected ||
    typeof window === "undefined" ||
    process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS !== "true"
  ) {
    return;
  }

  const host = window.location.hostname || "localhost";
  try {
    if (services.auth) {
      connectAuthEmulator(services.auth, `http://${host}:9099`, {
        disableWarnings: true,
      });
    }
    if (services.db) {
      connectFirestoreEmulator(services.db, host, 8080);
    }
    if (services.rtdb) {
      connectDatabaseEmulator(services.rtdb, host, 9000);
    }
    if (services.storage) {
      connectStorageEmulator(services.storage, host, 9199);
    }
    emulatorsConnected = true;
  } catch {
    // Emulators may already be connected across HMR reloads
  }
}
