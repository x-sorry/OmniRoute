import { NextResponse } from "next/server";
import { requireLocalManagementAuth } from "@/lib/x-sorry/auth";
import { syncPublicCatalogues } from "@/lib/x-sorry/catalogueAdapters";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const denied = await requireLocalManagementAuth(request);
  if (denied) return denied;
  try {
    const result = await syncPublicCatalogues();
    return NextResponse.json({ success: true, ...result });
  } catch (cause) {
    return NextResponse.json(
      { error: cause instanceof Error ? cause.message : "Catalogue synchronisation failed" },
      { status: 502 }
    );
  }
}
