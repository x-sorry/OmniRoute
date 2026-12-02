import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chooseFailover,
  getCallableAccountIds,
  importCatalogue,
  isCallable,
  listCatalogue,
  resetPlatformStateForTests,
  setEntitlement,
  setHealth,
  setQuota,
  upsertAccount,
} from "@/lib/x-sorry/platform";
import { saveXSorryAccount, saveXSorryEntitlement } from "@/lib/db/xSorryPlatform";
const provenance = {
  source: "operator import",
  observedAt: new Date().toISOString(),
  importedBy: "operator" as const,
};
afterEach(resetPlatformStateForTests);
describe("x-sorry platform entitlement and routing", () => {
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
