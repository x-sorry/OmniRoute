-- x-sorry unified catalogue, account entitlement, quota and health state.
CREATE TABLE IF NOT EXISTS x_sorry_models (id TEXT PRIMARY KEY, ecosystem TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_x_sorry_models_ecosystem ON x_sorry_models(ecosystem);
CREATE TABLE IF NOT EXISTS x_sorry_accounts (id TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS x_sorry_entitlements (account_id TEXT NOT NULL, model_id TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(account_id, model_id));
CREATE TABLE IF NOT EXISTS x_sorry_quotas (account_id TEXT NOT NULL, provider TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(account_id, provider));
CREATE TABLE IF NOT EXISTS x_sorry_health (account_id TEXT NOT NULL, provider TEXT NOT NULL, data_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(account_id, provider));
