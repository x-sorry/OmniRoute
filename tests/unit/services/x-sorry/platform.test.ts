import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chooseFailover,
  getCallableAccountIds,
  importCatalogue,
  isCallable,
  listActiveProviderConnections,
  listCatalogue,
  listHealth,
  syncAccountsFromConnections,
  resetPlatformStateForTests,
  setEntitlement,
  setHealth,
  setQuota,
  upsertAccount,
} from "@/lib/x-sorry/platform";
import { saveXSorryAccount, saveXSorryEntitlement } from "@/lib/db/xSorryPlatform";
import { getDbInstance } from "@/lib/db/core";
import { setQuotaCache } from "@/domain/quotaCache";
import { AUTHZ_HEADER_PEER_LOCALITY } from "@/server/authz/headers";
import { GET as getPlatformResource } from "@/app/api/x-sorry/v1/[resource]/route";
const provenance = {
  source: "operator import",
  observedAt: new Date().toISOString(),
  importedBy: "operator" as const,
};
const seededConnectionIds = new Set<string>();
function seedProviderConnection(
  id: string,
  provider: string,
  active = true,
  authType: string | null = null,
  testStatus: string | null = null
): void {
  seededConnectionIds.add(id);
  const now = new Date().toISOString();
  getDbInstance()
    .prepare(
      "INSERT INTO provider_connections (id, provider, name, auth_type, test_status, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(id, provider, `Test ${id}`, authType, testStatus, active ? 1 : 0, now, now);
}
afterEach(() => {
  resetPlatformStateForTests();
  const db = getDbInstance();
  for (const id of seededConnectionIds)
    db.prepare("DELETE FROM provider_connections WHERE id = ?").run(id);
  seededConnectionIds.clear();
});
describe("x-sorry platform entitlement and routing", () => {
  it("only registers active existing provider connections", () => {
    seedProviderConnection("known", "p");
    seedProviderConnection("inactive", "p", false);
    assert.deepEqual(listActiveProviderConnections(), [
      {
        id: "known",
        provider: "p",
        label: "Test known",
        authType: null,
        testStatus: null,
        lastHealthCheckAt: null,
        rateLimitedUntil: null,
        backoffLevel: 0,
      },
    ]);
    assert.throws(
      () =>
        upsertAccount({
          id: "missing",
          provider: "p",
          label: "Missing",
          authMode: "manual",
          enabled: true,
        }),
      /active OmniRoute provider connection/
    );
    assert.throws(
      () =>
        upsertAccount({
          id: "known",
          provider: "other",
          label: "Mismatch",
          authMode: "manual",
          enabled: true,
        }),
      /active OmniRoute provider connection/
    );
    assert.throws(
      () =>
        upsertAccount({
          id: "inactive",
          provider: "p",
          label: "Inactive",
          authMode: "manual",
          enabled: true,
        }),
      /active OmniRoute provider connection/
    );
    assert.equal(
      upsertAccount({
        id: "known",
        provider: "p",
        label: "Known",
        authMode: "manual",
        enabled: true,
      }).id,
      "known"
    );
  });
  it("returns live provider quota snapshots without inventing unknown percentages", async () => {
    seedProviderConnection("quota-live", "p");
    upsertAccount({
      id: "quota-live",
      provider: "p",
      label: "Quota live",
      authMode: "manual",
      enabled: true,
    });
    setQuotaCache("quota-live", "p", {
      weekly: {
        remainingPercentage: 0,
        resetAt: null,
        fractionReported: false,
        displayName: "Weekly",
      },
    });

    const request = new Request("http://127.0.0.1/api/x-sorry/v1/quotas", {
      headers: { [AUTHZ_HEADER_PEER_LOCALITY]: "loopback" },
    });
    const response = await getPlatformResource(request, {
      params: Promise.resolve({ resource: "quotas" }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      items: unknown[];
      live: Array<{
        accountId: string;
        provider: string;
        fresh: boolean;
        exhausted: boolean;
        windows: Array<{
          displayName: string;
          remainingPercentage: number;
          fractionReported: boolean;
        }>;
      }>;
    };
    assert.equal(body.items.length, 0);
    assert.equal(body.live.length, 1);
    assert.equal(body.live[0].accountId, "quota-live");
    assert.equal(body.live[0].provider, "p");
    assert.equal(body.live[0].fresh, true);
    assert.equal(body.live[0].exhausted, false);
    assert.deepEqual(body.live[0].windows, [
      {
        window: "weekly",
        displayName: "Weekly",
        remainingPercentage: 0,
        fractionReported: false,
        resetAt: null,
        observedAt: body.live[0].windows[0].observedAt,
        windowSeconds: null,
      },
    ]);
  });
  it("never treats catalogue presence as callable", () => {
    importCatalogue("opencode", [
      { id: "p/model", provider: "p", model: "model", access: "free", provenance },
    ]);
    assert.equal(isCallable("p/model", "missing"), false);
  });
  it("requires an enabled account and explicit entitlement", () => {
    importCatalogue("hermes", [
      {
        id: "p/model",
        provider: "p",
        model: "model",
        access: "subscription-required",
        requiredTier: "Pro",
        provenance,
      },
    ]);
    seedProviderConnection("a1", "p");
    const account = upsertAccount({
      id: "a1",
      provider: "p",
      label: "Primary",
      authMode: "manual",
      enabled: true,
      ...({ apiKey: "must-not-persist" } as never),
    });
    assert.equal("apiKey" in account, false);
    assert.equal(isCallable("p/model", "a1"), false);
    assert.throws(
      () =>
        setEntitlement({
          accountId: "a1",
          modelId: "p/model",
          granted: true,
          tier: "Plus",
          source: "operator verified",
          checkedAt: new Date().toISOString(),
        }),
      /exactly match/
    );
    assert.equal(isCallable("p/model", "a1"), false);
    saveXSorryEntitlement({
      accountId: "a1",
      modelId: "p/model",
      granted: true,
      tier: "Plus",
      source: "untrusted import",
      checkedAt: new Date().toISOString(),
    });
    assert.deepEqual(getCallableAccountIds("p/model"), []);
    setEntitlement({
      accountId: "a1",
      modelId: "p/model",
      granted: true,
      tier: "Pro",
      source: "operator verified",
      checkedAt: new Date().toISOString(),
    });
    assert.equal(isCallable("p/model", "a1"), true);
    assert.deepEqual(getCallableAccountIds("p/model"), ["a1"]);
    getDbInstance().prepare("UPDATE provider_connections SET is_active = 0 WHERE id = ?").run("a1");
    assert.equal(isCallable("p/model", "a1"), false);
    assert.deepEqual(getCallableAccountIds("p/model"), []);
  });
  it("rejects subscription entries without an exact tier", () => {
    assert.throws(
      () =>
        importCatalogue("hermes", [
          {
            id: "p/model",
            provider: "p",
            model: "model",
            access: "subscription-required",
            provenance,
          },
        ]),
      /exact required tier/
    );
  });
  it("does not partially import a malformed catalogue batch", () => {
    assert.throws(
      () =>
        importCatalogue("opencode", [
          { id: "p/valid", provider: "p", model: "valid", access: "free", provenance },
          {
            id: "p/invalid",
            provider: "p",
            model: "invalid",
            access: "subscription-required",
            provenance,
          },
        ]),
      /exact required tier/
    );
    assert.equal(listCatalogue().length, 0);
  });
  it("bounds deterministic failover and skips exhausted accounts", () => {
    importCatalogue("opencode", [
      { id: "p/model", provider: "p", model: "model", access: "api-paid", provenance },
    ]);
    for (const id of ["a1", "a2"]) {
      seedProviderConnection(id, "p");
      upsertAccount({
        id,
        provider: "p",
        label: id,
        authMode: "documented-api-key",
        enabled: true,
      });
      setEntitlement({
        accountId: id,
        modelId: "p/model",
        granted: true,
        source: "verified",
        checkedAt: new Date().toISOString(),
      });
    }
    setQuota({
      accountId: "a1",
      provider: "p",
      requestsRemaining: 0,
      observedAt: new Date().toISOString(),
    });
    setHealth({
      accountId: "a2",
      provider: "p",
      state: "healthy",
      consecutiveFailures: 0,
      checkedAt: new Date().toISOString(),
    });
    assert.deepEqual(
      chooseFailover([
        { accountId: "a1", modelId: "p/model", priority: 1 },
        { accountId: "a2", modelId: "p/model", priority: 2 },
      ]),
      { accountId: "a2", modelId: "p/model", priority: 2 }
    );
    assert.throws(() => chooseFailover([], 11), /between 1 and 10/);
  });
  it("refreshes persisted state so other workers updates take effect", () => {
    importCatalogue("opencode", [
      { id: "p/model", provider: "p", model: "model", access: "free", provenance },
    ]);
    seedProviderConnection("a1", "p");
    const account = upsertAccount({
      id: "a1",
      provider: "p",
      label: "Primary",
      authMode: "manual",
      enabled: true,
    });
    setEntitlement({
      accountId: "a1",
      modelId: "p/model",
      granted: true,
      source: "verified",
      checkedAt: new Date().toISOString(),
    });
    assert.equal(isCallable("p/model", "a1"), true);
    saveXSorryAccount({ ...account, enabled: false });
    assert.equal(isCallable("p/model", "a1"), false);
  });
});

it("blocks providers flagged avoid or ambiguous even if an operator grants an entitlement", () => {
  seedProviderConnection("tos-avoid", "agy");
  importCatalogue("opencode", [
    {
      id: "opencode:agy/example-model",
      provider: "agy",
      model: "agy/example-model",
      access: "free",
      provenance,
    },
  ]);
  upsertAccount({
    id: "tos-avoid",
    provider: "agy",
    label: "Restricted provider",
    authMode: "manual",
    enabled: true,
  });
  setEntitlement({
    accountId: "tos-avoid",
    modelId: "opencode:agy/example-model",
    granted: true,
    source: "operator override test",
  });
  assert.equal(isCallable("opencode:agy/example-model", "tos-avoid"), false);
});

it("syncs active OAuth connections without exposing credential fields", () => {
  seedProviderConnection("oauth-sync", "openai", true, "oauth", "active");
  const account = syncAccountsFromConnections().find((entry) => entry.id === "oauth-sync");
  assert.equal(account?.authMode, "provider-supported-oauth");
  assert.equal(account?.enabled, true);
  assert.equal(listHealth().find((entry) => entry.accountId === "oauth-sync")?.state, "healthy");
  const connection = listActiveProviderConnections().find((entry) => entry.id === "oauth-sync");
  assert.equal(connection?.authType, "oauth");
  assert.equal("apiKey" in (connection ?? {}), false);
  assert.equal("accessToken" in (connection ?? {}), false);
});
