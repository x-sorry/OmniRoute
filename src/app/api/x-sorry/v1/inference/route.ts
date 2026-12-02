import { NextResponse } from "next/server";
import { z } from "zod";
import { requireLocalManagementAuth } from "@/lib/x-sorry/auth";
import { getQuotaCacheOrSnapshot } from "@/domain/quotaCache";
import { omniRouteFetch } from "@omniroute/open-sse/mcp-server/internalFetch.ts";
import {
  chooseFailover,
  isCallable,
  listAccounts,
  listActiveProviderConnections,
  listCatalogue,
  listHealth,
  setHealth,
} from "@/lib/x-sorry/platform";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z
  .object({
    modelId: z.string().min(1).max(300),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["system", "user", "assistant"]),
            content: z.string().max(100_000),
          })
          .strict()
      )
      .min(1)
      .max(100),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().gt(0).lte(1).optional(),
    presencePenalty: z.number().min(-2).max(2).optional(),
    frequencyPenalty: z.number().min(-2).max(2).optional(),
    stop: z.union([z.string().max(1000), z.array(z.string().max(100)).min(1).max(4)]).optional(),
    seed: z.number().int().min(-2147483648).max(2147483647).optional(),
    maxTokens: z.number().int().min(1).max(32768).optional(),
    maxHops: z.number().int().min(1).max(10).optional(),
  })
  .strict();

function liveQuotaExhausted(accountId: string): boolean {
  try {
    const snapshot = getQuotaCacheOrSnapshot(accountId);
    if (!snapshot || Date.now() - snapshot.fetchedAt > 5 * 60 * 1000) return false;
    return snapshot.exhausted === true;
  } catch {
    return false;
  }
}

function statusFromError(message: string): number | null {
  const match = message.match(/\[(\d{3})\]/);
  return match ? Number(match[1]) : null;
}

export async function POST(request: Request) {
  const denied = await requireLocalManagementAuth(request);
  if (denied) return denied;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid inference request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const body = parsed.data;
  const model = listCatalogue().find((entry) => entry.id === body.modelId);
  if (!model) return NextResponse.json({ error: "Unknown catalogue model" }, { status: 404 });
  if (model.access === "unknown" || model.access === "unavailable") {
    return NextResponse.json(
      {
        error:
          "This model's access is not verified. Classify its access and grant an explicit account entitlement first.",
      },
      { status: 403 }
    );
  }

  const accountIds = new Set(
    listAccounts()
      .filter(
        (account) =>
          account.provider === model.provider && account.enabled && isCallable(model.id, account.id)
      )
      .map((account) => account.id)
  );
  const connections = new Map(
    listActiveProviderConnections().map((connection) => [connection.id, connection])
  );
  const candidates = [...accountIds]
    .filter((accountId) => connections.has(accountId))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, body.maxHops ?? 3)
    .map((accountId, index) => ({ modelId: model.id, accountId, priority: index + 1 }));

  const maxHops = body.maxHops ?? 3;
  const attempts: Array<{ accountId: string; status: number | null }> = [];
  let remaining = [...candidates];
  let lastError = "No eligible provider account is available.";

  for (let hop = 0; hop < maxHops && remaining.length; hop++) {
    const selected = chooseFailover(remaining, remaining.length, (candidate) => {
      const connection = connections.get(candidate.accountId);
      if (!connection) return false;
      if (connection.testStatus && connection.testStatus !== "active") return false;
      if (connection.rateLimitedUntil) {
        const until = Date.parse(connection.rateLimitedUntil);
        if (!Number.isFinite(until) || until > Date.now()) return false;
      }
      return !liveQuotaExhausted(candidate.accountId);
    });
    if (!selected) break;
    remaining = remaining.filter((candidate) => candidate.accountId !== selected.accountId);

    try {
      const result = await omniRouteFetch("/v1/chat/completions", {
        method: "POST",
        headers: { "x-omniroute-connection": selected.accountId },
        body: JSON.stringify({
          model: model.model,
          messages: body.messages,
          stream: false,
          ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
          ...(body.topP !== undefined ? { top_p: body.topP } : {}),
          ...(body.presencePenalty !== undefined ? { presence_penalty: body.presencePenalty } : {}),
          ...(body.frequencyPenalty !== undefined
            ? { frequency_penalty: body.frequencyPenalty }
            : {}),
          ...(body.stop !== undefined ? { stop: body.stop } : {}),
          ...(body.seed !== undefined ? { seed: body.seed } : {}),
          ...(body.maxTokens !== undefined ? { max_tokens: body.maxTokens } : {}),
        }),
        signal: AbortSignal.timeout(120_000),
      });
      setHealth({
        accountId: selected.accountId,
        provider: model.provider,
        state: "healthy",
        consecutiveFailures: 0,
        checkedAt: new Date().toISOString(),
      });
      const response =
        result && typeof result === "object" && !Array.isArray(result)
          ? (result as Record<string, unknown>)
          : { result };
      return NextResponse.json({
        ...response,
        x_sorry: {
          ecosystem: model.ecosystem,
          catalogueModelId: model.id,
          provider: model.provider,
          selectedAccountId: selected.accountId,
          attempts: [...attempts, { accountId: selected.accountId, status: 200 }],
          failoverHops: attempts.length,
        },
      });
    } catch (cause) {
      lastError = cause instanceof Error ? cause.message : "Upstream inference failed";
      const status = statusFromError(lastError);
      attempts.push({ accountId: selected.accountId, status });
      const previousHealth = listHealth().find(
        (entry) => entry.accountId === selected.accountId && entry.provider === model.provider
      );
      setHealth({
        accountId: selected.accountId,
        provider: model.provider,
        state: "degraded",
        consecutiveFailures: (previousHealth?.consecutiveFailures ?? 0) + 1,
        checkedAt: new Date().toISOString(),
      });
    }
  }

  return NextResponse.json(
    {
      error: "All eligible provider accounts failed or were unavailable.",
      detail: lastError.replace(/(?:Bearer\s+)[^\s]+/gi, "Bearer [redacted]").slice(0, 300),
      x_sorry: {
        catalogueModelId: model.id,
        provider: model.provider,
        attempts,
        failoverHops: attempts.length,
      },
    },
    { status: 503 }
  );
}
