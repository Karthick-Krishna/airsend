import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { AuthError, getClientIp, verifyRequestUser } from "@/lib/server/auth";
import { checkRateLimit } from "@/lib/server/rateLimit";
import { generateTemporaryTurnCredentials } from "@/lib/server/turnCredentials";

export async function POST(req: NextRequest) {
  try {
    const user = await verifyRequestUser(req);
    const ip = getClientIp(req);

    const rl = await checkRateLimit({
      scope: "turn_credentials",
      identifier: `${user.uid}:${ip}`,
      limit: 30,
      windowSeconds: 300,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: "TURN credential request rate limit exceeded" },
        { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
      );
    }

    const body = (await req.json()) as { transferId?: string };
    const transferId = String(body.transferId || "");
    if (!transferId) {
      return NextResponse.json({ error: "Missing transferId" }, { status: 400 });
    }

    const snap = await getAdminDb().collection("transfers").doc(transferId).get();
    if (!snap.exists) {
      return NextResponse.json({ error: "Transfer not found" }, { status: 404 });
    }
    const data = snap.data()!;
    const authorized: string[] = Array.isArray(data.authorizedReceiverUids)
      ? data.authorizedReceiverUids
      : [];

    if (data.ownerUid !== user.uid && !authorized.includes(user.uid)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const creds = generateTemporaryTurnCredentials(user.uid, transferId);
    return NextResponse.json(creds);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[turn/credentials] error:", err);
    return NextResponse.json(
      { error: "Failed to generate TURN credentials" },
      { status: 500 }
    );
  }
}
