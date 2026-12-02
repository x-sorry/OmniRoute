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
      headers: { "content-type": "application/json" },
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
