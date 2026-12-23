import { NextRequest, NextResponse } from "next/server";
import { cleanupExpiredTransfers } from "@/lib/server/cleanup";
import { verifyRequestUser } from "@/lib/server/auth";

async function authorizeCron(req: NextRequest): Promise<boolean> {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    return true;
  }
  try {
    const user = await verifyRequestUser(req);
    return user.isAdmin;
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest) {
  if (!(await authorizeCron(req))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await cleanupExpiredTransfers(100);
  return NextResponse.json({ ok: true, ...result });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
