import { NextResponse } from "next/server";
import { requireManagementAuth } from "@/lib/api/requireManagementAuth";
import { AUTHZ_HEADER_PEER_LOCALITY } from "@/server/authz/headers";

/** All x-sorry management and inference endpoints are trusted-loopback only. */
export async function requireLocalManagementAuth(request: Request): Promise<Response | null> {
  if (request.headers.get(AUTHZ_HEADER_PEER_LOCALITY) !== "loopback") {
    return NextResponse.json(
      { error: "This endpoint is available only to trusted loopback requests" },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }
  return requireManagementAuth(request);
}
