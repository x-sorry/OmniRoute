import { NextResponse } from "next/server";
import { z } from "zod";
import { validateBody, isValidationFailure } from "@/shared/validation/helpers";
import { requireLocalManagementAuth } from "@/lib/x-sorry/auth";
import { getQuotaCacheOrSnapshot } from "@/domain/quotaCache";
import { listActiveProviderConnections } from "@/lib/x-sorry/platform";
import {
  chooseFailover,
  importCatalogue,
  listAccounts,
  listCatalogue,
  listEntitlements,
  listHealth,
  listQuotas,
  setEntitlement,
  setHealth,
  setQuota,
  upsertAccount,
  type Ecosystem,
} from "@/lib/x-sorry/platform";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ resource: string }> };
const error = (message: string, status = 400) => NextResponse.json({ error: message }, { status });
function getLiveQuotaSnapshot(accountId: string) {
  try {
    const entry = getQuotaCacheOrSnapshot(accountId);
    if (!entry) return null;
    const windows = Object.entries(entry.quotas).map(([window, info]) => ({
      window,
      displayName: info.displayName ?? window,
      remainingPercentage: info.remainingPercentage,
      fractionReported: info.fractionReported !== false,
      resetAt: info.resetAt,
      observedAt: new Date(info.observedAt ?? entry.fetchedAt).toISOString(),
      windowSeconds: info.windowSeconds ?? null,
    }));
    return {
      accountId,
      provider: entry.provider,
      fetchedAt: new Date(entry.fetchedAt).toISOString(),
      fresh: Date.now() - entry.fetchedAt <= 5 * 60 * 1000,
      exhausted: entry.exhausted,
      nextResetAt: entry.nextResetAt,
      windows,
    };
  } catch {
    // A missing/temporarily unavailable quota snapshot must not break the control-plane API.
    return null;
  }
}
const provenanceSchema = z
  .object({
    source: z.string().min(1).max(200),
    sourceUrl: z.string().url().optional(),
    observedAt: z.string().min(1),
    importedBy: z.enum(["operator", "public-catalogue", "provider-api"]),
  })
  .strict();
const schemas: Record<string, z.ZodTypeAny> = {
  catalogue: z
    .object({
      ecosystem: z.enum(["opencode", "hermes"]),
      items: z
        .array(
          z
            .object({
              id: z.string().min(1).max(300),
              provider: z.string().min(1).max(100),
              model: z.string().min(1).max(300),
              displayName: z.string().max(300).optional(),
              access: z.enum([
                "free",
                "subscription-required",
                "api-paid",
                "unavailable",
                "unknown",
              ]),
              requiredTier: z.string().min(1).max(100).optional(),
              limits: z
                .object({
                  rpm: z.number().nonnegative().nullable().optional(),
                  rpd: z.number().nonnegative().nullable().optional(),
                  tpm: z.number().nonnegative().nullable().optional(),
                  tpd: z.number().nonnegative().nullable().optional(),
                })
                .strict()
                .optional(),
              monthlyTokenBudget: z.string().max(100).nullable().optional(),
              contextWindow: z.number().int().positive().nullable().optional(),
              speedRank: z.number().int().min(1).max(11).optional(),
              intelligenceRank: z.number().int().min(1).max(1000).optional(),
              supportsVision: z.boolean().optional(),
              supportsTools: z.boolean().optional(),
              provenance: provenanceSchema,
              notes: z.string().max(1000).optional(),
            })
            .strict()
        )
        .max(10000),
    })
    .strict(),
  accounts: z
    .object({
      id: z.string().min(1).max(200),
      provider: z.string().min(1).max(100),
      label: z.string().min(1).max(200),
      authMode: z.enum(["documented-api-key", "provider-supported-oauth", "manual"]),
      enabled: z.boolean(),
      createdAt: z.string().optional(),
    })
    .strict(),
  entitlements: z
    .object({
      accountId: z.string().min(1),
      modelId: z.string().min(1),
      granted: z.boolean(),
      tier: z.string().min(1).max(100).optional(),
      source: z.string().min(1).max(200),
      checkedAt: z.string().optional(),
      expiresAt: z.string().optional(),
    })
    .strict(),
  quotas: z
    .object({
      accountId: z.string().min(1),
      provider: z.string().min(1),
      requestsRemaining: z.number().nonnegative().optional(),
      tokensRemaining: z.number().nonnegative().optional(),
      requestsLimit: z.number().nonnegative().optional(),
      tokensLimit: z.number().nonnegative().optional(),
      requestsPerMinuteRemaining: z.number().nonnegative().optional(),
      requestsPerDayRemaining: z.number().nonnegative().optional(),
      tokensPerMinuteRemaining: z.number().nonnegative().optional(),
      tokensPerDayRemaining: z.number().nonnegative().optional(),
      requestsPerMinuteLimit: z.number().nonnegative().optional(),
      requestsPerDayLimit: z.number().nonnegative().optional(),
      tokensPerMinuteLimit: z.number().nonnegative().optional(),
      tokensPerDayLimit: z.number().nonnegative().optional(),
      resetAt: z.string().optional(),
      observedAt: z.string().optional(),
    })
    .strict(),
  health: z
    .object({
      accountId: z.string().min(1),
      provider: z.string().min(1),
      state: z.enum(["healthy", "degraded", "unhealthy", "unknown"]),
      consecutiveFailures: z.number().int().nonnegative(),
      checkedAt: z.string().optional(),
    })
    .strict(),
  failover: z
    .object({
      candidates: z
        .array(
          z
            .object({
              modelId: z.string().min(1),
              accountId: z.string().min(1),
              priority: z.number().finite(),
            })
            .strict()
        )
        .max(1000),
      maxHops: z.number().int().min(1).max(10).optional(),
    })
    .strict(),
};
export async function GET(request: Request, context: Context) {
  const denied = await requireLocalManagementAuth(request);
  if (denied) return denied;
  const { resource } = await context.params;
  switch (resource) {
    case "catalogue": {
      const e = new URL(request.url).searchParams.get("ecosystem") as Ecosystem | null;
      if (e && e !== "opencode" && e !== "hermes")
        return error("ecosystem must be opencode or hermes");
      return NextResponse.json({ items: listCatalogue(e ?? undefined) });
    }
    case "connections": {
      // Project only non-secret provider-connection metadata. Never SELECT credential columns.
      return NextResponse.json({ items: listActiveProviderConnections() });
    }
    case "accounts":
      return NextResponse.json({ items: listAccounts() });
    case "entitlements":
      return NextResponse.json({ items: listEntitlements() });
    case "quotas": {
      const live = listAccounts()
        .map((account) => getLiveQuotaSnapshot(account.id))
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      return NextResponse.json({ items: listQuotas(), live });
    }
    case "health":
      return NextResponse.json({ items: listHealth() });
    default:
      return error("Unknown resource", 404);
  }
}
export async function POST(request: Request, context: Context) {
  const denied = await requireLocalManagementAuth(request);
  if (denied) return denied;
  const { resource } = await context.params;
  const schema = schemas[resource];
  if (!schema) return error("Unknown resource", 404);
  try {
    const rawBody = await request.json();
    const validation = validateBody(schema, rawBody);
    if (isValidationFailure(validation)) return error(validation.error.message);
    const body = validation.data as Record<string, unknown>;
    switch (resource) {
      case "catalogue":
        return NextResponse.json(
          { items: importCatalogue(body.ecosystem as Ecosystem, body.items as never[]) },
          { status: 201 }
        );
      case "accounts":
        return NextResponse.json({ item: upsertAccount(body as never) }, { status: 201 });
      case "entitlements":
        return NextResponse.json({ item: setEntitlement(body as never) }, { status: 201 });
      case "quotas":
        return NextResponse.json({ item: setQuota(body as never) }, { status: 201 });
      case "health":
        return NextResponse.json({ item: setHealth(body as never) }, { status: 201 });
      case "failover": {
        const connectionsById = new Map(
          listActiveProviderConnections().map((connection) => [connection.id, connection])
        );
        const selected = chooseFailover(
          body.candidates as never[],
          typeof body.maxHops === "number" ? body.maxHops : 3,
          (candidate) => {
            const connection = connectionsById.get(candidate.accountId);
            if (!connection) return false;
            if (connection.testStatus && connection.testStatus !== "active") return false;
            if (connection.rateLimitedUntil) {
              const unavailableUntil = Date.parse(connection.rateLimitedUntil);
              if (!Number.isFinite(unavailableUntil) || unavailableUntil > Date.now()) return false;
            }
            return getLiveQuotaSnapshot(candidate.accountId)?.exhausted !== true;
          }
        );
        return NextResponse.json({ selected });
      }
      default:
        return error("Unknown resource", 404);
    }
  } catch (e) {
    return error(e instanceof Error ? e.message : "Invalid request");
  }
}
