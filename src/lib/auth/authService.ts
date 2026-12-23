"use client";

import {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInAnonymously,
  signOut as firebaseSignOut,
  updateProfile,
  onAuthStateChanged,
  type User,
} from "firebase/auth";
import { doc, getDoc, serverTimestamp, setDoc, type Timestamp } from "firebase/firestore";
import { getFirebaseAuth, getFirebaseDb, isFirebaseConfigured } from "@/lib/firebase/client";
import type { UserProfile } from "@/types/transfer";

export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function signInWithEmail(
  email: string,
  password: string
): Promise<User> {
  const auth = getFirebaseAuth();
  const result = await signInWithEmailAndPassword(auth, email, password);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string
): Promise<User> {
  const auth = getFirebaseAuth();
  const result = await createUserWithEmailAndPassword(auth, email, password);
  if (displayName.trim()) {
    await updateProfile(result.user, { displayName: displayName.trim() });
  }
  await ensureUserProfile(result.user, displayName.trim());
  return result.user;
}

export async function signInAsGuest(): Promise<User> {
  const auth = getFirebaseAuth();
  const result = await signInAnonymously(auth);
  await ensureUserProfile(result.user, "Guest Device");
  return result.user;
}

export async function signOutUser(): Promise<void> {
  if (!isFirebaseConfigured()) return;
  const auth = getFirebaseAuth();
  await firebaseSignOut(auth);
}

export async function getIdToken(forceRefresh = false): Promise<string> {
  const auth = getFirebaseAuth();
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Authentication required. Please sign in or continue as guest.");
  }
  return user.getIdToken(forceRefresh);
}

export async function ensureAuthenticatedUser(): Promise<User> {
  const auth = getFirebaseAuth();
  if (auth.currentUser) {
    await ensureUserProfile(auth.currentUser);
    return auth.currentUser;
  }
  return signInAsGuest();
}

export async function ensureUserProfile(
  user: User,
  overrideDisplayName?: string
): Promise<UserProfile> {
  const db = getFirebaseDb();
  const userRef = doc(db, "users", user.uid);
  const snap = await getDoc(userRef);

  if (snap.exists()) {
    const data = snap.data() as Record<string, unknown>;
    const createdAtVal = data.createdAt as Timestamp | number | undefined;
    const createdAtMs =
      typeof createdAtVal === "number"
        ? createdAtVal
        : createdAtVal && typeof createdAtVal.toMillis === "function"
        ? createdAtVal.toMillis()
        : Date.now();
    return {
      uid: String(data.uid || user.uid),
      displayName: String(data.displayName || "AirSend User"),
      email: (data.email as string | null) ?? null,
      photoURL: (data.photoURL as string | null) ?? null,
      createdAt: createdAtMs,
      accountStatus: (data.accountStatus as "active" | "suspended") || "active",
      storageUsage: Number(data.storageUsage || 0),
      transferCount: Number(data.transferCount || 0),
      role: (data.role as "user" | "admin") || "user",
      isAnonymous: user.isAnonymous,
      fcmTokens: Array.isArray(data.fcmTokens) ? (data.fcmTokens as string[]) : undefined,
    };
  }

  const displayName =
    overrideDisplayName ||
    user.displayName ||
    (user.isAnonymous ? "Guest Device" : user.email?.split("@")[0] || "AirSend User");

  await setDoc(userRef, {
    uid: user.uid,
    displayName: displayName.slice(0, 100),
    email: user.email ? user.email.slice(0, 200) : null,
    photoURL: user.photoURL ? user.photoURL.slice(0, 500) : null,
    createdAt: serverTimestamp(),
    accountStatus: "active",
    storageUsage: 0,
    transferCount: 0,
    role: "user",
  });

  return {
    uid: user.uid,
    displayName: displayName.slice(0, 100),
    email: user.email || null,
    photoURL: user.photoURL || null,
    createdAt: Date.now(),
    accountStatus: "active",
    storageUsage: 0,
    transferCount: 0,
    role: "user",
    isAnonymous: user.isAnonymous,
  };
}

export function subscribeAuthState(
  callback: (user: User | null) => void
): () => void {
  if (!isFirebaseConfigured()) {
    callback(null);
    return () => {};
  }
  const auth = getFirebaseAuth();
  return onAuthStateChanged(auth, callback);
}
