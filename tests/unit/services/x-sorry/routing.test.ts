import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-x-sorry-routing-"));
process.env.DATA_DIR = dataDir;
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
process.env.API_KEY_SECRET = process.env.API_KEY_SECRET || "x-sorry-routing-test-secret";
process.env.INITIAL_PASSWORD = "";

const core = await import("@/lib/db/core");
const providersDb = await import("@/lib/db/providers");
const auth = await import("@/sse/services/auth");
const quotaCache = await import("@/domain/quotaCache");
const platform = await import("@/lib/x-sorry/platform");
const { saveXSorryEntitlement } = await import("@/lib/db/xSorryPlatform");
const { POST: postPlatformResource } = await import("@/app/api/x-sorry/v1/[resource]/route");
const { POST: postInference } = await import("@/app/api/x-sorry/v1/inference/route");
const { AUTHZ_HEADER_PEER_LOCALITY } = await import("@/server/authz/headers");
const loopbackHeaders = {
  "content-type": "application/json",
  [AUTHZ_HEADER_PEER_LOCALITY]: "loopback",
};

test.after(() => {
  quotaCache.__clearForTests();
  core.resetDbInstance();
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("catalogued models select only the explicitly entitled provider account", async () => {
  const primary = await providersDb.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "x-sorry-unentitled-primary",
    apiKey: "sk-x-sorry-primary-test",
    isActive: true,
    testStatus: "active",
    priority: 1,
    providerSpecificData: {},
  });
  const entitled = await providersDb.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "x-sorry-entitled-secondary",
    apiKey: "sk-x-sorry-secondary-test",
    isActive: true,
    testStatus: "active",
    priority: 2,
    providerSpecificData: {},
  });
  assert.ok(primary?.id);
  assert.ok(entitled?.id);

  const modelId = "gpt-4o";
  platform.importCatalogue("opencode", [
    {
      id: modelId,
      provider: "openai",
      model: modelId,
      access: "subscription-required",
      requiredTier: "Pro",
      provenance: {
        source: "routing integration test",
        observedAt: new Date().toISOString(),
        importedBy: "operator",
      },
    },
  ]);

  for (const [connection, label] of [
    [primary, "Primary"],
    [entitled, "Entitled"],
  ] as const) {
    platform.upsertAccount({
      id: connection.id,
      provider: "openai",
      label,
      authMode: "documented-api-key",
      enabled: true,
    });
  }

  // Simulate an old or externally imported mismatched grant: runtime routing
  // must still fail closed even if data bypassed the validated management API.
  saveXSorryEntitlement({
    accountId: primary.id,
    modelId,
    granted: true,
    tier: "Plus",
    source: "untrusted legacy import",
    checkedAt: new Date().toISOString(),
  });
  platform.setEntitlement({
    accountId: entitled.id,
    modelId,
    granted: true,
    tier: "Pro",
    source: "operator verified",
    checkedAt: new Date().toISOString(),
  });

  const selected = await auth.getProviderCredentials("openai", null, null, modelId);
  assert.equal(selected?.connectionId, entitled.id);

  // Once the only correctly entitled account is disabled, the catalogued
  // model must return no credentials rather than silently falling back.
  await providersDb.updateProviderConnection(entitled.id, { isActive: false });
  const denied = await auth.getProviderCredentials("openai", null, null, modelId);
  assert.equal(denied, null);

  // Models not registered in either x-sorry catalogue retain OmniRoute's
  // existing provider selection behaviour.
  const ordinary = await auth.getProviderCredentials("openai", null, null, "gpt-4o-mini");
  assert.equal(ordinary?.connectionId, primary.id);
});

test("failover preview also excludes natively unhealthy and rate-limited connections", async () => {
  const connection = await providersDb.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "x-sorry-failover-native-health",
    apiKey: "sk-x-sorry-failover-test",
    isActive: true,
    testStatus: "active",
    providerSpecificData: {},
  });
  assert.ok(connection?.id);

  const modelId = "gpt-4o";
  platform.importCatalogue("opencode", [
    {
      id: modelId,
      provider: "openai",
      model: modelId,
      access: "free",
      provenance: {
        source: "routing integration test",
        observedAt: new Date().toISOString(),
        importedBy: "operator",
      },
    },
  ]);
  platform.upsertAccount({
    id: connection.id,
    provider: "openai",
    label: "Failover account",
    authMode: "documented-api-key",
    enabled: true,
  });
  platform.setEntitlement({
    accountId: connection.id,
    modelId,
    granted: true,
    source: "operator verified",
  });
  platform.setHealth({
    accountId: connection.id,
    provider: "openai",
    state: "healthy",
    consecutiveFailures: 0,
  });
  platform.setQuota({
    accountId: connection.id,
    provider: "openai",
    requestsRemaining: 100,
  });

  const requestFailover = async () => {
    const request = new Request("http://127.0.0.1/api/x-sorry/v1/failover", {
      method: "POST",
      headers: loopbackHeaders,
      body: JSON.stringify({
        candidates: [{ modelId, accountId: connection.id, priority: 1 }],
        maxHops: 3,
      }),
    });
    const response = await postPlatformResource(request, {
      params: Promise.resolve({ resource: "failover" }),
    });
    assert.equal(response.status, 200);
    return ((await response.json()) as { selected: unknown }).selected;
  };

  assert.deepEqual(await requestFailover(), {
    modelId,
    accountId: connection.id,
    priority: 1,
  });

  await providersDb.updateProviderConnection(connection.id, {
    rateLimitedUntil: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(await requestFailover(), null);

  await providersDb.updateProviderConnection(connection.id, {
    rateLimitedUntil: null,
    testStatus: "expired",
  });
  assert.equal(await requestFailover(), null);

  await providersDb.updateProviderConnection(connection.id, { testStatus: "active" });
  quotaCache.setQuotaCache(connection.id, "openai", {
    daily: {
      remainingPercentage: 0,
      resetAt: new Date(Date.now() + 60_000).toISOString(),
    },
  });
  assert.equal(await requestFailover(), null);
});

test("inference pins the entitled account and retries only the next eligible account", async () => {
  const first = await providersDb.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "x-sorry-inference-first",
    apiKey: "sk-x-sorry-inference-first",
    isActive: true,
    testStatus: "active",
    providerSpecificData: {},
  });
  const second = await providersDb.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "x-sorry-inference-second",
    apiKey: "sk-x-sorry-inference-second",
    isActive: true,
    testStatus: "active",
    providerSpecificData: {},
  });
  assert.ok(first?.id);
  assert.ok(second?.id);

  const modelId = "opencode:openai/gpt-4o";
  platform.importCatalogue("opencode", [
    {
      id: modelId,
      provider: "openai",
      model: "openai/gpt-4o",
      access: "api-paid",
      provenance: {
        source: "inference integration test",
        observedAt: new Date().toISOString(),
        importedBy: "operator",
      },
    },
  ]);
  platform.syncAccountsFromConnections();
  const accounts = platform
    .listAccounts()
    .filter((account) => [first.id, second.id].includes(account.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(accounts.length, 2);
  for (const account of accounts) {
    platform.setEntitlement({
      accountId: account.id,
      modelId,
      granted: true,
      source: "test fixture entitlement",
    });
  }

  const originalFetch = globalThis.fetch;
  const attempted: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    assert.match(url, /\/v1\/chat\/completions$/);
    const headers = new Headers(init?.headers);
    const pinned = headers.get("x-omniroute-connection");
    assert.ok(pinned);
    attempted.push(pinned);
    const requestBody = JSON.parse(String(init?.body)) as {
      model: string;
      stream: boolean;
      temperature?: number;
      top_p?: number;
      presence_penalty?: number;
      frequency_penalty?: number;
      stop?: string[];
      seed?: number;
      max_tokens?: number;
    };
    assert.equal(requestBody.model, "openai/gpt-4o");
    assert.equal(requestBody.stream, false);
    assert.equal(requestBody.temperature, 0.4);
    assert.equal(requestBody.top_p, 0.8);
    assert.equal(requestBody.presence_penalty, 0.2);
    assert.equal(requestBody.frequency_penalty, 0.3);
    assert.deepEqual(requestBody.stop, ["END"]);
    assert.equal(requestBody.seed, 42);
    assert.equal(requestBody.max_tokens, 512);
    if (pinned === accounts[0].id) {
      return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
        headers: loopbackHeaders,
      });
    }
    return new Response(
      JSON.stringify({
        id: "chatcmpl-x-sorry-test",
        model: "openai/gpt-4o",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "inference passed" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const request = new Request("http://127.0.0.1/api/x-sorry/v1/inference", {
      method: "POST",
      headers: loopbackHeaders,
      body: JSON.stringify({
        modelId,
        messages: [{ role: "user", content: "test" }],
        temperature: 0.4,
        topP: 0.8,
        presencePenalty: 0.2,
        frequencyPenalty: 0.3,
        stop: ["END"],
        seed: 42,
        maxTokens: 512,
        maxHops: 2,
      }),
    });
    const response = await postInference(request);
    assert.equal(response.status, 200, await response.clone().text());
    const result = (await response.json()) as {
      choices: Array<{ message: { content: string } }>;
      x_sorry: { selectedAccountId: string; failoverHops: number };
    };
    assert.equal(result.choices[0]?.message.content, "inference passed");
    assert.equal(result.x_sorry.selectedAccountId, accounts[1].id);
    assert.equal(result.x_sorry.failoverHops, 1);
    assert.deepEqual(attempted, [accounts[0].id, accounts[1].id]);
    assert.equal(
      platform.listHealth().find((entry) => entry.accountId === accounts[0].id)?.state,
      "degraded"
    );
    assert.equal(
      platform.listHealth().find((entry) => entry.accountId === accounts[1].id)?.state,
      "healthy"
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("x-sorry management routes reject requests without trusted loopback locality", async () => {
  const request = new Request("http://127.0.0.1/api/x-sorry/v1/accounts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const response = await postPlatformResource(request, {
    params: Promise.resolve({ resource: "accounts" }),
  });
  assert.equal(response.status, 403);
});
