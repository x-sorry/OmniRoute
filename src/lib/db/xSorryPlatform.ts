import { getDbInstance } from "./core.ts";
type Row = { data_json: string };
const parse = <T>(row: Row): T => JSON.parse(row.data_json) as T;
const stamp = () => new Date().toISOString();
export type XSorryProviderConnection = {
  id: string;
  provider: string;
  label: string;
  authType: string | null;
  testStatus: string | null;
  lastHealthCheckAt: string | null;
  rateLimitedUntil: string | null;
  backoffLevel: number;
};
export function listActiveXSorryProviderConnections(): XSorryProviderConnection[] {
  return getDbInstance()
    .prepare(
      "SELECT id, provider, COALESCE(NULLIF(display_name, ''), NULLIF(name, ''), provider) AS label, auth_type AS authType, test_status AS testStatus, last_health_check_at AS lastHealthCheckAt, rate_limited_until AS rateLimitedUntil, backoff_level AS backoffLevel FROM provider_connections WHERE is_active = 1 ORDER BY provider, label, id"
    )
    .all() as XSorryProviderConnection[];
}
export function isActiveXSorryProviderConnection(id: string, provider: string): boolean {
  const row = getDbInstance()
    .prepare(
      "SELECT 1 AS active FROM provider_connections WHERE id = ? AND provider = ? AND is_active = 1"
    )
    .get(id, provider) as { active: number } | undefined;
  return row?.active === 1;
}
export function saveXSorryModels(
  values: Array<{ id: string; ecosystem: string; value: unknown }>
): void {
  const db = getDbInstance();
  const insert = db.prepare(
    "INSERT INTO x_sorry_models(id,ecosystem,data_json,updated_at) VALUES(@id,@ecosystem,@data,@at) ON CONFLICT(id) DO UPDATE SET ecosystem=excluded.ecosystem,data_json=excluded.data_json,updated_at=excluded.updated_at"
  );
  const saveMany = db.transaction(
    (items: Array<{ id: string; ecosystem: string; value: unknown }>) => {
      for (const item of items)
        insert.run({
          id: item.id,
          ecosystem: item.ecosystem,
          data: JSON.stringify(item.value),
          at: stamp(),
        });
    }
  );
  saveMany(values);
}
export function listXSorryModels<T>(ecosystem?: string): T[] {
  const rows = ecosystem
    ? getDbInstance()
        .prepare("SELECT data_json FROM x_sorry_models WHERE ecosystem=? ORDER BY id")
        .all(ecosystem)
    : getDbInstance().prepare("SELECT data_json FROM x_sorry_models ORDER BY ecosystem,id").all();
  return (rows as Row[]).map(parse<T>);
}
export function saveXSorryAccount<T extends { id: string }>(v: T): void {
  getDbInstance()
    .prepare(
      "INSERT INTO x_sorry_accounts(id,data_json,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at"
    )
    .run(v.id, JSON.stringify(v), stamp());
}
export function listXSorryAccounts<T>(): T[] {
  return (
    getDbInstance().prepare("SELECT data_json FROM x_sorry_accounts ORDER BY id").all() as Row[]
  ).map(parse<T>);
}
export function saveXSorryEntitlement<T extends { accountId: string; modelId: string }>(
  v: T
): void {
  getDbInstance()
    .prepare(
      "INSERT INTO x_sorry_entitlements(account_id,model_id,data_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(account_id,model_id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at"
    )
    .run(v.accountId, v.modelId, JSON.stringify(v), stamp());
}
export function listXSorryEntitlements<T>(): T[] {
  return (
    getDbInstance()
      .prepare("SELECT data_json FROM x_sorry_entitlements ORDER BY account_id,model_id")
      .all() as Row[]
  ).map(parse<T>);
}
export function saveXSorryQuota<T extends { accountId: string; provider: string }>(v: T): void {
  getDbInstance()
    .prepare(
      "INSERT INTO x_sorry_quotas(account_id,provider,data_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(account_id,provider) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at"
    )
    .run(v.accountId, v.provider, JSON.stringify(v), stamp());
}
export function listXSorryQuotas<T>(): T[] {
  return (
    getDbInstance()
      .prepare("SELECT data_json FROM x_sorry_quotas ORDER BY account_id,provider")
      .all() as Row[]
  ).map(parse<T>);
}
export function saveXSorryHealth<T extends { accountId: string; provider: string }>(v: T): void {
  getDbInstance()
    .prepare(
      "INSERT INTO x_sorry_health(account_id,provider,data_json,updated_at) VALUES(?,?,?,?) ON CONFLICT(account_id,provider) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at"
    )
    .run(v.accountId, v.provider, JSON.stringify(v), stamp());
}
export function listXSorryHealth<T>(): T[] {
  return (
    getDbInstance()
      .prepare("SELECT data_json FROM x_sorry_health ORDER BY account_id,provider")
      .all() as Row[]
  ).map(parse<T>);
}
export function getXSorryCallableAccountIds(modelId: string): string[] | null {
  const db = getDbInstance();
  const modelRow = db.prepare("SELECT data_json FROM x_sorry_models WHERE id=?").get(modelId) as
    Row | undefined;
  if (!modelRow) return null;
  const model = JSON.parse(modelRow.data_json) as {
    provider: string;
    access: string;
    requiredTier?: string;
  };
  if (model.access === "unknown" || model.access === "unavailable") return [];
  const rows = db
    .prepare(
      "SELECT a.id AS account_id,a.data_json AS account_json,e.data_json AS entitlement_json FROM x_sorry_entitlements e INNER JOIN x_sorry_accounts a ON a.id=e.account_id INNER JOIN provider_connections p ON p.id=a.id AND p.provider=? AND p.is_active=1 WHERE e.model_id=?"
    )
    .all(model.provider, modelId) as Array<{
    account_id: string;
    account_json: string;
    entitlement_json: string;
  }>;
  const nowMs = Date.now();
  return rows
    .filter((row) => {
      const account = JSON.parse(row.account_json) as { provider: string; enabled: boolean };
      const entitlement = JSON.parse(row.entitlement_json) as {
        granted: boolean;
        tier?: string;
        expiresAt?: string;
      };
      return (
        account.enabled === true &&
        account.provider === model.provider &&
        entitlement.granted === true &&
        (model.access !== "subscription-required" || entitlement.tier === model.requiredTier) &&
        (!entitlement.expiresAt || Date.parse(entitlement.expiresAt) > nowMs)
      );
    })
    .map((row) => row.account_id);
}
export function clearXSorryPlatformForTests(): void {
  const db = getDbInstance();
  db.exec(
    "DELETE FROM x_sorry_models; DELETE FROM x_sorry_accounts; DELETE FROM x_sorry_entitlements; DELETE FROM x_sorry_quotas; DELETE FROM x_sorry_health;"
  );
}
