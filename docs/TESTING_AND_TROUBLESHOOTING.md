# Testing & Production Troubleshooting Guide

## 1. Automated Verification

Run unit & protocol tests, TypeScript check, and Next.js production build:

```bash
npm test
npm run typecheck
npm run build
```

## 2. Real-Device Network Compatibility Test Matrix

Verify these scenarios across Chrome, Safari (macOS/iOS), Firefox, and Android Chrome:

| Scenario | Expected Engine & Behavior |
|---|---|
| Same Wi-Fi (LAN) | `Direct P2P (Local / Host)` (`p2p_host`) |
| Wi-Fi <-> 4G/5G Mobile Data | `Direct P2P (NAT / STUN)` (`p2p_srflx`) or `TURN Relay (UDP)` |
| Symmetric NAT / CGNAT <-> Enterprise Firewall | Automatic ICE restart -> `TURN Relay (TLS 443)` (`turn_tls`) without restarting UI |
| Temporary Wi-Fi drop (<15s) | `Reconnecting` -> ICE restart -> resumes from last verified chunk/file |
| Browser refresh mid-transfer (Cloud) | Resumes from saved `part-*` checkpoint in localStorage without re-uploading completed parts |
| Offline Receiver / Sender closes tab | Use `Encrypted Cloud` mode; receiver picks up via `#k=` link or QR code until expiry |
| Multi-GB File / Nested Folder | Constant-memory `Blob.slice()` + OPFS / `showDirectoryPicker` + incremental SHA-256 verification |

## 3. Production Troubleshooting

- **`auth/unauthorized-domain` on Google Sign-In**: Add your Vercel domain (without `https://` or port) under Firebase Console -> Authentication -> Settings -> Authorized Domains.
- **TURN Relay not connecting (`turn_udp`/`turn_tls`)**: Verify `TURN_URLS` and `TURN_CREDENTIAL_SECRET` match `/etc/turnserver.conf` `static-auth-secret`, and test with Trickle ICE (`https://webrtc.github.io/samples/src/content/peerconnection/trickle-ice/`). Ensure UDP 49152–65535 and TCP 443 are open in cloud security groups.
- **Cloud upload fails with CORS error**: Run `gsutil cors set cors.json gs://<your-bucket>` with your exact origin.
- **Cloud download 500 on `getSignedUrl`**: Ensure the Firebase Admin service account has `roles/iam.serviceAccountTokenCreator` in Google Cloud IAM.
- **Expired files not deleted**: Verify `CRON_SECRET` is configured in Vercel and Cloud Functions `cleanupExpiredTransfers` is deployed on Blaze plan.
