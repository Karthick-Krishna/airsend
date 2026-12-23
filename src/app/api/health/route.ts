import { NextResponse } from "next/server";

export async function GET() {
  const hasClientFirebase = Boolean(
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY &&
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
  );
  const hasAdminFirebase = Boolean(
    process.env.FIREBASE_ADMIN_PROJECT_ID &&
      process.env.FIREBASE_ADMIN_CLIENT_EMAIL &&
      process.env.FIREBASE_ADMIN_PRIVATE_KEY
  );
  const hasTurn = Boolean(
    process.env.TURN_URLS && process.env.TURN_CREDENTIAL_SECRET
  );

  return NextResponse.json({
    ok: true,
    service: "airsend",
    timestamp: Date.now(),
    capabilities: {
      firebaseClientConfigured: hasClientFirebase,
      firebaseAdminConfigured: hasAdminFirebase,
      turnRelayConfigured: hasTurn,
    },
  });
}
