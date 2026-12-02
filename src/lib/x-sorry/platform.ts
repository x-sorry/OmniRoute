import { FREE_TIER_TOS } from "@omniroute/open-sse/config/freeTierCatalog.ts";
import {
  clearXSorryPlatformForTests,
  getXSorryCallableAccountIds,
  isActiveXSorryProviderConnection,
  listActiveXSorryProviderConnections,
  listXSorryAccounts,
  listXSorryEntitlements,
  listXSorryHealth,
  listXSorryModels,
  listXSorryQuotas,
  saveXSorryAccount,
  saveXSorryEntitlement,
  saveXSorryHealth,
  saveXSorryModels,
  saveXSorryQuota,
} from "@/lib/db/xSorryPlatform";
export type Ecosystem = "opencode" | "hermes";
export type AccessKind = "free" | "subscription-required" | "api-paid" | "unavailable" | "unknown";
export type HealthState = "healthy" | "degraded" | "unhealthy" | "unknown";
export interface Provenance {
  source: string;
  sourceUrl?: string;
  observedAt: string;
  importedBy: "operator" | "public-catalogue" | "provider-api";
}
export interface ModelEntry {
  id: string;
  ecosystem: Ecosystem;
  provider: string;
  model: string;
  displayName?: string;
  access: AccessKind;
  requiredTier?: string;
  /** Provider-reported free-tier limits; null means the source did not publish a value. */
  limits?: { rpm?: number | null; rpd?: number | null; tpm?: number | null; tpd?: number | null };
  monthlyTokenBudget?: string | null;
  contextWindow?: number | null;
  speedRank?: number;
  intelligenceRank?: number;
  supportsVision?: boolean;
  supportsTools?: boolean;
  provenance: Provenance;
  notes?: string;
}
export interface ProviderAccount {
  id: string;
  provider: string;
  label: string;
  authMode: "documented-api-key" | "provider-supported-oauth" | "manual";
  enabled: boolean;
  createdAt: string;
}
export interface Entitlement {
  accountId: string;
  modelId: string;
  granted: boolean;
  /** Exact named subscription tier; required for subscription-required models. */
  tier?: string;
  source: string;
  checkedAt: string;
  expiresAt?: string;
}
export interface Quota {
  accountId: string;
  provider: string;
  requestsRemaining?: number;
  tokensRemaining?: number;
  requestsLimit?: number;
  tokensLimit?: number;
  requestsPerMinuteRemaining?: number;
  requestsPerDayRemaining?: number;
  tokensPerMinuteRemaining?: number;
  tokensPerDayRemaining?: number;
  requestsPerMinuteLimit?: number;
  requestsPerDayLimit?: number;
  tokensPerMinuteLimit?: number;
  tokensPerDayLimit?: number;
  resetAt?: string;
  observedAt: string;
}
export interface Health {
  accountId: string;
  provider: string;
  state: HealthState;
  consecutiveFailures: number;
  checkedAt: string;
}
export interface FailoverCandidate {
  modelId: string;
  accountId: string;
  priority: number;
}
const now = () => new Date().toISOString();
const models = new Map<string, ModelEntry>();
const accounts = new Map<string, ProviderAccount>();
const entitlements = new Map<string, Entitlement>();
const quotas = new Map<string, Quota>();
const health = new Map<string, Health>();
const pair = (a: string, b: string) => a + "::" + b;
function refreshState(): void {
  models.clear();
  for (const v of listXSorryModels<ModelEntry>()) models.set(v.id, v);
  accounts.clear();
  for (const v of listXSorryAccounts<ProviderAccount>()) accounts.set(v.id, v);
  entitlements.clear();
  for (const v of listXSorryEntitlements<Entitlement>())
    entitlements.set(pair(v.accountId, v.modelId), v);
  quotas.clear();
  for (const v of listXSorryQuotas<Quota>()) quotas.set(pair(v.accountId, v.provider), v);
  health.clear();
  for (const v of listXSorryHealth<Health>()) health.set(pair(v.accountId, v.provider), v);
}
function canCall(modelId: string, accountId: string): boolean {
  const model = models.get(modelId),
    account = accounts.get(accountId),
    grant = entitlements.get(pair(accountId, modelId));
  return Boolean(
    model &&
    account?.enabled &&
    account.provider === model.provider &&
    isActiveXSorryProviderConnection(account.id, account.provider) &&
    grant?.granted === true &&
    (model.access !== "subscription-required" || grant.tier === model.requiredTier) &&
    model.access !== "unavailable" &&
    model.access !== "unknown" &&
    FREE_TIER_TOS[model.provider] !== "avoid" &&
    FREE_TIER_TOS[model.provider] !== "ambiguous" &&
    (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now())
  );
}
export function importCatalogue(
  ecosystem: Ecosystem,
  entries: Array<Omit<ModelEntry, "ecosystem">>
): ModelEntry[] {
  refreshState();
  if (!Array.isArray(entries) || entries.length > 10000)
    throw new Error("Catalogue must contain at most 10000 entries");
  const ids = new Set<string>();
  const imported = entries.map((raw) => {
    if (
      typeof raw.id !== "string" ||
      !raw.id ||
      raw.id.length > 300 ||
      typeof raw.provider !== "string" ||
      !raw.provider ||
      typeof raw.model !== "string" ||
      !raw.model ||
      typeof raw.provenance?.source !== "string" ||
      !raw.provenance.source
    )
      throw new Error(
        "Each model requires bounded string id, provider, model and provenance.source"
      );
    if (ids.has(raw.id)) throw new Error("Duplicate model id in catalogue import");
    ids.add(raw.id);
    if (models.has(raw.id) && models.get(raw.id)?.ecosystem !== ecosystem)
      throw new Error(
        "Model id already belongs to the other ecosystem; use a provider-qualified unique id"
      );
    if (
      !["free", "subscription-required", "api-paid", "unavailable", "unknown"].includes(raw.access)
    )
      throw new Error("Invalid access classification");
    if (raw.access === "subscription-required" && !raw.requiredTier)
      throw new Error("subscription-required entries must name the exact required tier");
    const provenance: Provenance = {
      source: raw.provenance.source,
      sourceUrl: raw.provenance.sourceUrl,
      observedAt: raw.provenance.observedAt || now(),
      importedBy: raw.provenance.importedBy,
    };
    if (!["operator", "public-catalogue", "provider-api"].includes(provenance.importedBy))
      throw new Error("Invalid provenance.importedBy");
    if (provenance.sourceUrl) {
      const url = new URL(provenance.sourceUrl);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new Error(
          "sourceUrl must be a public HTTP(S) URL without credentials, query or fragment"
        );
    }
    if (provenance.observedAt && Number.isNaN(Date.parse(provenance.observedAt)))
      throw new Error("Invalid provenance.observedAt");
    const entry: ModelEntry = {
      id: raw.id,
      ecosystem,
      provider: raw.provider,
      model: raw.model,
      displayName: raw.displayName,
      access: raw.access,
      requiredTier: raw.requiredTier,
      limits: raw.limits,
      monthlyTokenBudget: raw.monthlyTokenBudget,
      contextWindow: raw.contextWindow,
      speedRank: raw.speedRank,
      intelligenceRank: raw.intelligenceRank,
      supportsVision: raw.supportsVision,
      supportsTools: raw.supportsTools,
      provenance,
      notes: raw.notes,
    };
    return entry;
  });
  saveXSorryModels(imported.map((entry) => ({ id: entry.id, ecosystem, value: entry })));
  for (const entry of imported) models.set(entry.id, entry);
  return imported;
}
export function listCatalogue(ecosystem?: Ecosystem): ModelEntry[] {
  refreshState();
  return [...models.values()].filter((m) => !ecosystem || m.ecosystem === ecosystem);
}
export function hasCatalogueModel(modelId: string): boolean {
  refreshState();
  return models.has(modelId);
}
export function getCallableAccountIds(modelId: string): string[] | null {
  return getXSorryCallableAccountIds(modelId);
}
export function listActiveProviderConnections() {
  return listActiveXSorryProviderConnections();
}

/** Mirror active OmniRoute connection metadata without reading credential fields. */
export function syncAccountsFromConnections(): ProviderAccount[] {
  const existingAccounts = new Map(listAccounts().map((account) => [account.id, account]));
  const syncedIds = new Set<string>();
  const existingHealth = new Map(
    listHealth().map((entry) => [pair(entry.accountId, entry.provider), entry])
  );
  for (const connection of listActiveXSorryProviderConnections()) {
    syncedIds.add(connection.id);
    const existing = existingAccounts.get(connection.id);
    const authMode: ProviderAccount["authMode"] = connection.authType
      ?.toLowerCase()
      .includes("oauth")
      ? "provider-supported-oauth"
      : connection.authType
        ? "documented-api-key"
        : (existing?.authMode ?? "manual");
    upsertAccount({
      id: connection.id,
      provider: connection.provider,
      label: connection.label,
      authMode,
      enabled: existing?.enabled ?? true,
      createdAt: existing?.createdAt,
    });
    const healthKey = pair(connection.id, connection.provider);
    const healthEntry = existingHealth.get(healthKey);
    if (!healthEntry || (healthEntry.state === "unknown" && connection.testStatus === "active")) {
      setHealth({
        accountId: connection.id,
        provider: connection.provider,
        state: connection.testStatus === "active" ? "healthy" : "unknown",
        consecutiveFailures: 0,
        checkedAt: now(),
      });
    }
  }
  return listAccounts().filter((account) => syncedIds.has(account.id));
}

export function upsertAccount(
  input: Omit<ProviderAccount, "createdAt"> & { createdAt?: string }
): ProviderAccount {
  refreshState();
  if (
    typeof input.id !== "string" ||
    !input.id ||
    typeof input.provider !== "string" ||
    !input.provider ||
    typeof input.label !== "string" ||
    !input.label
  )
    throw new Error("Account id, provider and label are required");
  if (!["documented-api-key", "provider-supported-oauth", "manual"].includes(input.authMode))
    throw new Error("Unsupported authentication mode");
  if (!isActiveXSorryProviderConnection(input.id, input.provider))
    throw new Error(
      "Account must reference an active OmniRoute provider connection with the same provider"
    );
  const value: ProviderAccount = {
    id: input.id,
    provider: input.provider,
    label: input.label,
    authMode: input.authMode,
    enabled: input.enabled === true,
    createdAt: input.createdAt ?? now(),
  };
  accounts.set(value.id, value);
  saveXSorryAccount(value);
  return value;
}
export function listAccounts(): ProviderAccount[] {
  refreshState();
  return [...accounts.values()];
}
export function setEntitlement(input: Entitlement): Entitlement {
  refreshState();
  if (typeof input.accountId !== "string" || !accounts.has(input.accountId))
    throw new Error("Unknown provider account");
  if (typeof input.modelId !== "string" || !models.has(input.modelId))
    throw new Error("Unknown catalogue model");
  const model = models.get(input.modelId)!;
  if (accounts.get(input.accountId)?.provider !== model.provider)
    throw new Error("Account and model provider mismatch");
  if (model.access === "subscription-required" && input.tier !== model.requiredTier)
    throw new Error("Entitlement tier must exactly match the catalogue requiredTier");
  if (typeof input.source !== "string" || !input.source)
    throw new Error("Entitlement source is required");
  if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt)))
    throw new Error("Invalid entitlement expiry");
  const value: Entitlement = {
    accountId: input.accountId,
    modelId: input.modelId,
    granted: input.granted === true,
    tier: input.tier,
    source: input.source,
    checkedAt: input.checkedAt || now(),
    expiresAt: input.expiresAt,
  };
  entitlements.set(pair(value.accountId, value.modelId), value);
  saveXSorryEntitlement(value);
  return value;
}
export function listEntitlements(): Entitlement[] {
  refreshState();
  return [...entitlements.values()];
}
export function isCallable(modelId: string, accountId: string): boolean {
  refreshState();
  return canCall(modelId, accountId);
}
export function setQuota(input: Quota): Quota {
  refreshState();
  if (
    typeof input.accountId !== "string" ||
    !accounts.has(input.accountId) ||
    typeof input.provider !== "string" ||
    !input.provider ||
    accounts.get(input.accountId)?.provider !== input.provider
  )
    throw new Error("Unknown provider account or provider mismatch");
  for (const field of [
    "requestsRemaining",
    "tokensRemaining",
    "requestsLimit",
    "tokensLimit",
    "requestsPerMinuteRemaining",
    "requestsPerDayRemaining",
    "tokensPerMinuteRemaining",
    "tokensPerDayRemaining",
    "requestsPerMinuteLimit",
    "requestsPerDayLimit",
    "tokensPerMinuteLimit",
    "tokensPerDayLimit",
  ] as const) {
    const n = input[field];
    if (n !== undefined && (!Number.isFinite(n) || n < 0))
      throw new Error(field + " must be a non-negative finite number");
  }
  const value: Quota = {
    accountId: input.accountId,
    provider: input.provider,
    requestsRemaining: input.requestsRemaining,
    tokensRemaining: input.tokensRemaining,
    requestsLimit: input.requestsLimit,
    tokensLimit: input.tokensLimit,
    requestsPerMinuteRemaining: input.requestsPerMinuteRemaining,
    requestsPerDayRemaining: input.requestsPerDayRemaining,
    tokensPerMinuteRemaining: input.tokensPerMinuteRemaining,
    tokensPerDayRemaining: input.tokensPerDayRemaining,
    requestsPerMinuteLimit: input.requestsPerMinuteLimit,
    requestsPerDayLimit: input.requestsPerDayLimit,
    tokensPerMinuteLimit: input.tokensPerMinuteLimit,
    tokensPerDayLimit: input.tokensPerDayLimit,
    resetAt: input.resetAt,
    observedAt: input.observedAt || now(),
  };
  quotas.set(pair(value.accountId, value.provider), value);
  saveXSorryQuota(value);
  return value;
}
export function listQuotas(): Quota[] {
  refreshState();
  return [...quotas.values()];
}
export function setHealth(input: Health): Health {
  refreshState();
  if (
    typeof input.accountId !== "string" ||
    !accounts.has(input.accountId) ||
    typeof input.provider !== "string" ||
    !input.provider ||
    accounts.get(input.accountId)?.provider !== input.provider
  )
    throw new Error("Unknown provider account or provider mismatch");
  if (!["healthy", "degraded", "unhealthy", "unknown"].includes(input.state))
    throw new Error("Invalid health state");
  if (!Number.isInteger(input.consecutiveFailures) || input.consecutiveFailures < 0)
    throw new Error("consecutiveFailures must be a non-negative integer");
  const value: Health = {
    accountId: input.accountId,
    provider: input.provider,
    state: input.state,
    consecutiveFailures: input.consecutiveFailures,
    checkedAt: input.checkedAt || now(),
  };
  health.set(pair(value.accountId, value.provider), value);
  saveXSorryHealth(value);
  return value;
}
export function listHealth(): Health[] {
  refreshState();
  return [...health.values()];
}
export function chooseFailover(
  candidates: FailoverCandidate[],
  maxHops = 3,
  runtimeEligible?: (candidate: FailoverCandidate) => boolean
): FailoverCandidate | null {
  refreshState();
  if (!Number.isInteger(maxHops) || maxHops < 1 || maxHops > 10)
    throw new Error("maxHops must be an integer between 1 and 10");
  if (!Array.isArray(candidates) || candidates.length > 1000)
    throw new Error("candidates must be an array of at most 1000 entries");
  for (const c of candidates) {
    if (
      !c ||
      typeof c.modelId !== "string" ||
      typeof c.accountId !== "string" ||
      !Number.isFinite(c.priority)
    )
      throw new Error("Each candidate requires modelId, accountId and numeric priority");
  }
  const ordered = [...candidates].sort(
    (a, b) =>
      a.priority - b.priority ||
      a.modelId.localeCompare(b.modelId) ||
      a.accountId.localeCompare(b.accountId)
  );
  let inspected = 0;
  for (const candidate of ordered) {
    if (inspected++ >= maxHops) break;
    if (runtimeEligible && !runtimeEligible(candidate)) continue;
    if (!canCall(candidate.modelId, candidate.accountId)) continue;
    const account = accounts.get(candidate.accountId)!;
    const status = health.get(pair(candidate.accountId, account.provider));
    if (!status || status.state !== "healthy") continue;
    const quota = quotas.get(pair(candidate.accountId, account.provider));
    if (
      quota?.requestsRemaining === 0 ||
      quota?.tokensRemaining === 0 ||
      quota?.requestsPerMinuteRemaining === 0 ||
      quota?.requestsPerDayRemaining === 0 ||
      quota?.tokensPerMinuteRemaining === 0 ||
      quota?.tokensPerDayRemaining === 0
    )
      continue;
    return candidate;
  }
  return null;
}
export function resetPlatformStateForTests(): void {
  models.clear();
  accounts.clear();
  entitlements.clear();
  quotas.clear();
  health.clear();
  clearXSorryPlatformForTests();
}
