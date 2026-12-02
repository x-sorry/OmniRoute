import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-x-sorry-routing-"));
process.env.DATA_DIR = dataDir;
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";
process.env.API_KEY_SECRET = process.env.API_KEY_SECRET || "x-sorry-routing-test-secret";

const core = await import("@/lib/db/core");
const providersDb = await import("@/lib/db/providers");
const auth = await import("@/sse/services/auth");
const platform = await import("@/lib/x-sorry/platform");
const { saveXSorryEntitlement } = await import("@/lib/db/xSorryPlatform");

test.after(() => {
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
