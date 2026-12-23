# AirSend — Global High-Speed E2EE File Transfer Platform

AirSend is a production-ready global file transfer web application built with **Next.js (App Router, TypeScript, Tailwind CSS)**, **Firebase (Auth, Firestore, Realtime Database, Cloud Storage, Cloud Functions, Cloud Messaging)**, **WebRTC DataChannels**, **STUN/TURN**, and **Web Crypto API (ECDH P-256 + AES-256-GCM + streaming SHA-256)**.

---

## Architecture Overview

1. **Engine 1 — Direct Peer-to-Peer (WebRTC DataChannel)**:
   - Ordered reliable `RTCDataChannel` (`ordered: true`) with adaptive chunk sizing (32–256 KiB), `bufferedAmount` / `bufferedAmountLowThreshold` flow control, and O(1) memory streaming via `Blob.slice()` + **Origin Private File System (OPFS)** / File System Access API (`showDirectoryPicker`).
   - End-to-end encryption via **ECDH P-256 + HKDF-SHA-256** (with optional PBKDF2 password binding) and per-chunk **AES-256-GCM** with unique 96-bit IVs and AAD authentication.
   - Streaming **SHA-256** integrity verification via `hash-wasm` before completion.

2. **Engine 2 — TURN Relay Fallback**:
   - Server-minted ephemeral Coturn HMAC-SHA1 credentials (`/api/turn/credentials` & Cloud Function `generateTurnCredentials`) supporting UDP, TCP, TLS, and **TURNS on port 443**.
   - Live ICE candidate pair inspection (`host`, `srflx`, `prflx`, `relay`), RTT & packet loss monitoring, automatic ICE restart, and automatic relay escalation.

3. **Engine 3 — Encrypted Cloud Storage Fallback**:
   - Browser-side chunked **AES-256-GCM** encryption + direct `uploadBytesResumable` to Firebase Cloud Storage (`transfers/{transferId}/encrypted/{fileId}/part-*.enc`).
   - File bytes never pass through Next.js / Vercel API routes.
   - Short-lived v4 Signed URLs for approved receivers, part-level resume checkpoints, and automated expiry cleanup.

---

## Project Structure

```
airsend/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── admin/stats/route.ts
│   │   │   ├── cron/cleanup/route.ts
│   │   │   ├── health/route.ts
│   │   │   ├── transfers/
│   │   │   │   ├── create/route.ts
│   │   │   │   ├── resolve/route.ts
│   │   │   │   ├── [transferId]/route.ts
│   │   │   │   └── cloud/
│   │   │   │       ├── authorize-upload/route.ts
│   │   │   │       └── authorize-download/route.ts
│   │   │   └── turn/credentials/route.ts
│   │   ├── admin/page.tsx
│   │   ├── r/[code]/page.tsx
│   │   ├── globals.css
│   │   ├── layout.tsx
│   │   └── page.tsx
│   ├── components/
│   │   ├── AuthDialog.tsx
│   │   ├── DashboardClient.tsx
│   │   ├── Navbar.tsx
│   │   ├── QrCodeModal.tsx
│   │   ├── QrScannerModal.tsx
│   │   ├── ReceivePanel.tsx
│   │   ├── SendPanel.tsx
│   │   ├── SettingsDialog.tsx
│   │   ├── ThemeProvider.tsx
│   │   ├── TransferHistoryPanel.tsx
│   │   └── TransferProgressCard.tsx
│   ├── lib/
│   │   ├── auth/authService.ts
│   │   ├── cloud/cloudTransfer.ts
│   │   ├── crypto/{encryption.ts,integrity.ts}
│   │   ├── firebase/{client.ts,admin.ts}
│   │   ├── notifications/fcm.ts
│   │   ├── server/{auth.ts,cleanup.ts,rateLimit.ts,transferCodes.ts,turnCredentials.ts}
│   │   ├── transfer/{chunkEngine.ts,fileUtils.ts,resumeManager.ts}
│   │   └── webrtc/{iceConfig.ts,p2pEngine.ts,signaling.ts}
│   └── types/transfer.ts
├── functions/src/index.ts         # Firebase Cloud Functions v2 (scheduled cleanup + TURN)
├── firestore.rules                # Strict owner/admin/server-validated rules
├── firestore.indexes.json         # Composite indexes for queries & cleanup
├── database.rules.json            # Realtime Database signaling rules
├── storage.rules                  # Private encrypted Cloud Storage rules
├── cors.json                      # Cloud Storage CORS for browser direct transfers
├── firebase.json                  # Firebase services & Emulator Suite config
├── vercel.json                    # Vercel Cron cleanup schedule
├── docs/
│   ├── TURN_SERVER_SETUP.md
│   └── TESTING_AND_TROUBLESHOOTING.md
└── tests/                         # Vitest automated unit & protocol suite
```

---

## Firebase Setup Instructions

1. Create a Firebase project in the [Firebase Console](https://console.firebase.google.com/) (Blaze plan required for Cloud Functions v2 and Cloud Storage signed URLs).
2. Enable **Authentication** providers: Google, Email/Password, and Anonymous.
3. Provision **Cloud Firestore** (Standard edition), **Realtime Database**, and **Cloud Storage**.
4. Install Firebase CLI (`npm i -g firebase-tools`) and deploy rules, indexes, and functions:
   ```bash
   firebase login
   firebase use <your-project-id>
   firebase deploy --only firestore:rules,firestore:indexes,database,storage
   cd functions && npm install && npm run build && cd ..
   firebase functions:secrets:set TURN_CREDENTIAL_SECRET
   firebase deploy --only functions
   ```
5. Apply Storage CORS so browser `uploadBytesResumable` and signed downloads work across your Vercel domain:
   ```bash
   # Edit cors.json to include your production domain
   gsutil cors set cors.json gs://<your-storage-bucket>
   ```
6. Grant IAM permission `Service Account Token Creator` (`roles/iam.serviceAccountTokenCreator`) to your Firebase Admin service account if generating v4 Signed URLs from Vercel.

---

## Local Development

1. Copy `.env.example` to `.env.local` and fill in your Firebase Web, Firebase Admin, `TRANSFER_CODE_SECRET`, `TRANSFER_SESSION_SECRET`, and TURN settings.
2. Optionally run the Firebase Emulator Suite locally (`NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true`):
   ```bash
   firebase emulators:start
   ```
3. Run the Next.js dev server and tests:
   ```bash
   npm run dev
   npm test
   npm run typecheck
   npm run build
   ```

---

## Vercel Deployment

1. Push this repository to GitHub (never commit `.env.local`).
2. Import the repository in **Vercel** -> Project Settings -> **Environment Variables** and add all keys from `.env.example` (including `FIREBASE_ADMIN_PRIVATE_KEY` with `\n` line breaks or multiline).
3. Add your Vercel domain (`your-app.vercel.app` and custom domain) to:
   - Firebase Console -> Authentication -> Settings -> **Authorized domains**
   - `cors.json` -> re-run `gsutil cors set cors.json gs://<bucket>`
4. `vercel.json` configures a daily Vercel Cron job (`0 2 * * *`, compatible with both Hobby and Pro plans) calling `/api/cron/cleanup` authenticated with `CRON_SECRET` (Pro plans can optionally change it to `*/15 * * * *`; Firebase Cloud Functions also runs every 15 minutes).

---

## Cost & Bandwidth Considerations

- **Direct P2P Transfers**: Zero cloud bandwidth cost! Only tiny JSON SDP/ICE signaling packets traverse Firebase Realtime Database.
- **TURN Relay Transfers**: Relayed bytes count toward your Coturn VM's egress bandwidth (10–30% of real-world peers behind symmetric NAT / enterprise firewalls typically need TURN). Configure `turnRelayBandwidthLimitMbps` in Admin Settings and Coturn `max-bps` to cap abuse.
- **Cloud Storage Fallback**: Encrypted parts live temporarily until `expiresAt` and are purged every 15 minutes by both `cleanupExpiredTransfers` (Cloud Functions) and `/api/cron/cleanup` (Vercel Cron) to minimize GCS storage costs.
