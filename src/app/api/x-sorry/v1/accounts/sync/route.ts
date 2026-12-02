import { NextResponse } from "next/server";
import { requireLocalManagementAuth } from "@/lib/x-sorry/auth";
import { syncAccountsFromConnections } from "@/lib/x-sorry/platform";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const denied = await requireLocalManagementAuth(request);
  if (denied) return denied;
  try {
    const items = syncAccountsFromConnections();
    return NextResponse.json({ success: true, synced: items.length, items });
  } catch (cause) {
    return NextResponse.json(
      { error: cause instanceof Error ? cause.message : "Account synchronisation failed" },
      { status: 500 }
    );
  }
}
