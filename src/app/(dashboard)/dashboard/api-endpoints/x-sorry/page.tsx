"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { matchesSearch } from "@/shared/utils/turkishText";
import { PageHeader } from "@omniroute/ui-kit/page-header";
import { Badge, Button, Card, Input, Select, Textarea } from "@/shared/components";

type Model = {
  id: string;
  ecosystem: "opencode" | "hermes";
  provider: string;
  model: string;
  displayName?: string;
  access: string;
  requiredTier?: string;
  limits?: { rpm?: number | null; rpd?: number | null; tpm?: number | null; tpd?: number | null };
  monthlyTokenBudget?: string | null;
  contextWindow?: number | null;
  speedRank?: number;
  intelligenceRank?: number;
  supportsVision?: boolean;
  supportsTools?: boolean;
};
type Connection = {
  id: string;
  provider: string;
  label: string;
  authType?: string | null;
  testStatus: string | null;
  lastHealthCheckAt: string | null;
  rateLimitedUntil: string | null;
  backoffLevel: number;
};
type Account = { id: string; provider: string; label: string; authMode: string; enabled: boolean };
type Entitlement = {
  accountId: string;
  modelId: string;
  granted: boolean;
  tier?: string;
  source: string;
};
type Quota = {
  accountId: string;
  provider: string;
  requestsRemaining?: number;
  tokensRemaining?: number;
};
type Health = { accountId: string; provider: string; state: string; consecutiveFailures: number };
type LiveQuotaWindow = {
  window: string;
  displayName: string;
  remainingPercentage: number;
  fractionReported: boolean;
  resetAt: string | null;
  observedAt: string;
  windowSeconds: number | null;
};
type LiveQuota = {
  accountId: string;
  provider: string;
  fetchedAt: string;
  fresh: boolean;
  exhausted: boolean;
  nextResetAt: string | null;
  windows: LiveQuotaWindow[];
};
type Snapshot = {
  models: Model[];
  connections: Connection[];
  accounts: Account[];
  entitlements: Entitlement[];
  quotas: Quota[];
  liveQuotas: LiveQuota[];
  health: Health[];
};

const EXAMPLE = JSON.stringify(
  {
    ecosystem: "opencode",
    items: [
      {
        id: "opencode:provider/model-id",
        provider: "provider",
        model: "provider/model-id",
        access: "subscription-required",
        requiredTier: "Pro",
        provenance: {
          source: "official public catalogue",
          sourceUrl: "https://provider.example/models",
          observedAt: new Date().toISOString(),
          importedBy: "public-catalogue",
        },
      },
    ],
  },
  null,
  2
);

async function api<T>(resource: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/x-sorry/v1/${resource}`, {
    cache: "no-store",
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = typeof body?.error === "string" ? body.error : body?.error?.message;
    throw new Error(detail || `Request failed (HTTP ${response.status})`);
  }
  return body as T;
}

function optionalNumber(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

export default function XSorryPlatformPage() {
  const [data, setData] = useState<Snapshot>({
    models: [],
    connections: [],
    accounts: [],
    entitlements: [],
    quotas: [],
    liveQuotas: [],
    health: [],
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [catalogueJson, setCatalogueJson] = useState(EXAMPLE);
  const [modelSearch, setModelSearch] = useState("");
  const [inferenceModelId, setInferenceModelId] = useState("");
  const [inferencePrompt, setInferencePrompt] = useState("");
  const [inferenceSystemPrompt, setInferenceSystemPrompt] = useState("");
  const [inferenceTemperature, setInferenceTemperature] = useState("0.7");
  const [inferenceMaxTokens, setInferenceMaxTokens] = useState("2048");
  const [inferenceMessages, setInferenceMessages] = useState<
    Array<{ role: "user" | "assistant"; content: string }>
  >([]);
  const [inferenceOutput, setInferenceOutput] = useState("");
  const [inferenceMeta, setInferenceMeta] = useState("");
  const [classificationModelId, setClassificationModelId] = useState("");
  const [classificationAccess, setClassificationAccess] = useState("unknown");
  const [classificationTier, setClassificationTier] = useState("");

  const [accountId, setAccountId] = useState("");
  const [authMode, setAuthMode] = useState("manual");

  const [grantAccount, setGrantAccount] = useState("");
  const [grantModel, setGrantModel] = useState("");
  const [grantTier, setGrantTier] = useState("");
  const [grantSource, setGrantSource] = useState("operator verified");

  const [quotaAccount, setQuotaAccount] = useState("");
  const [requestsRemaining, setRequestsRemaining] = useState("");
  const [tokensRemaining, setTokensRemaining] = useState("");
  const [healthAccount, setHealthAccount] = useState("");
  const [healthState, setHealthState] = useState("healthy");
  const [failures, setFailures] = useState("0");

  const [failoverModel, setFailoverModel] = useState("");
  const [failoverMessage, setFailoverMessage] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [catalogue, connections, accounts, entitlements, quotas, health] = await Promise.all([
        api<{ items: Model[] }>("catalogue"),
        api<{ items: Connection[] }>("connections"),
        api<{ items: Account[] }>("accounts"),
        api<{ items: Entitlement[] }>("entitlements"),
        api<{ items: Quota[]; live: LiveQuota[] }>("quotas"),
        api<{ items: Health[] }>("health"),
      ]);
      setData({
        models: catalogue.items,
        connections: connections.items,
        accounts: accounts.items,
        entitlements: entitlements.items,
        quotas: quotas.items,
        liveQuotas: quotas.live,
        health: health.items,
      });
      setAccountId((value) => value || connections.items[0]?.id || "");
      setGrantAccount((value) => value || accounts.items[0]?.id || "");
      setQuotaAccount((value) => value || accounts.items[0]?.id || "");
      setHealthAccount((value) => value || accounts.items[0]?.id || "");
      setGrantModel((value) => value || catalogue.items[0]?.id || "");
      setFailoverModel((value) => value || catalogue.items[0]?.id || "");
      setInferenceModelId((value) => value || catalogue.items[0]?.id || "");
      setClassificationModelId((value) => value || catalogue.items[0]?.id || "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load platform data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(refresh);
  }, [refresh]);

  const selectedConnection = data.connections.find((connection) => connection.id === accountId);
  const selectedModel = data.models.find((model) => model.id === grantModel);
  const selectedClassificationModel = data.models.find(
    (model) => model.id === classificationModelId
  );
  const selectedInferenceModel = data.models.find((model) => model.id === inferenceModelId);
  const selectedQuotaAccount = data.accounts.find((account) => account.id === quotaAccount);
  const selectedHealthAccount = data.accounts.find((account) => account.id === healthAccount);
  const matchingModels = data.models.filter(
    (model) =>
      matchesSearch(model.id, modelSearch) ||
      matchesSearch(model.displayName, modelSearch) ||
      matchesSearch(model.provider, modelSearch) ||
      matchesSearch(model.ecosystem, modelSearch) ||
      matchesSearch(model.access, modelSearch)
  );
  const filteredModels = matchingModels.slice(0, 100);

  async function submit(resource: string, payload: unknown, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(resource, { method: "POST", body: JSON.stringify(payload) });
      setNotice(success);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function importCatalogue() {
    try {
      await submit("catalogue", JSON.parse(catalogueJson), "Catalogue imported.");
    } catch {
      setError("Catalogue JSON is invalid.");
    }
  }

  async function syncCatalogue() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{
        opencode: number;
        hermes: number;
        freeLLMApi: number;
        modelsDev: number;
        freeLLMApiVersion?: string;
        warnings: string[];
      }>("catalogue/sync", { method: "POST" });
      setNotice(
        `Synced ${result.opencode} OpenCode and ${result.hermes} Hermes entries. Sources: ${result.freeLLMApi} verified FreeLLMAPI free-tier models${result.freeLLMApiVersion ? ` (v${result.freeLLMApiVersion})` : ""}, ${result.modelsDev} models.dev entries.${result.warnings.length ? ` Warnings: ${result.warnings.join(" ")}` : ""}`
      );
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Catalogue synchronisation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function syncAccounts() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ synced: number }>("accounts/sync", { method: "POST" });
      setNotice(
        `Synced ${result.synced} active provider connections into the platform account registry.`
      );
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Account synchronisation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function classifyModel() {
    if (!selectedClassificationModel) return;
    const model = selectedClassificationModel;
    await submit(
      "catalogue",
      {
        ecosystem: model.ecosystem,
        items: [
          {
            id: model.id,
            provider: model.provider,
            model: model.model,
            displayName: model.displayName,
            access: classificationAccess,
            ...(classificationAccess === "subscription-required"
              ? { requiredTier: classificationTier.trim() }
              : {}),
            provenance: {
              source: "Operator-verified access classification",
              observedAt: new Date().toISOString(),
              importedBy: "operator",
            },
            notes:
              "Access classification explicitly verified by the operator. This does not grant account entitlement.",
          },
        ],
      },
      "Model access classification saved."
    );
  }

  async function runInference() {
    if (!selectedInferenceModel || !inferencePrompt.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    setInferenceOutput("");
    setInferenceMeta("");
    const userMessage = inferencePrompt.trim();
    const messages = [
      ...(inferenceSystemPrompt.trim()
        ? [{ role: "system" as const, content: inferenceSystemPrompt.trim() }]
        : []),
      ...inferenceMessages,
      { role: "user" as const, content: userMessage },
    ];
    try {
      const result = await api<Record<string, unknown>>("inference", {
        method: "POST",
        body: JSON.stringify({
          modelId: selectedInferenceModel.id,
          messages,
          temperature: Number(inferenceTemperature),
          maxTokens: Number(inferenceMaxTokens),
          maxHops: 3,
        }),
      });
      const choices = Array.isArray(result.choices)
        ? (result.choices as Array<Record<string, unknown>>)
        : [];
      const message = choices[0]?.message as Record<string, unknown> | undefined;
      setInferenceOutput(
        typeof message?.content === "string" ? message.content : JSON.stringify(result, null, 2)
      );
      const assistantContent =
        typeof message?.content === "string" ? message.content : JSON.stringify(result, null, 2);
      setInferenceMessages((previous) =>
        [
          ...previous,
          { role: "user" as const, content: userMessage },
          { role: "assistant" as const, content: assistantContent },
        ].slice(-40)
      );
      setInferencePrompt("");
      setInferenceMeta(JSON.stringify(result.x_sorry ?? {}, null, 2));
      setNotice("Inference completed through the selected provider account.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Inference failed.");
    } finally {
      setBusy(false);
    }
  }

  async function previewFailover() {
    const model = data.models.find((entry) => entry.id === failoverModel);
    const candidates = model
      ? data.accounts
          .filter((account) => account.provider === model.provider)
          .map((account, index) => ({
            modelId: model.id,
            accountId: account.id,
            priority: index + 1,
          }))
      : [];
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ selected: { accountId: string; modelId: string } | null }>(
        "failover",
        {
          method: "POST",
          body: JSON.stringify({ candidates, maxHops: 3 }),
        }
      );
      setFailoverMessage(
        result.selected
          ? `Selected account ${result.selected.accountId} for ${result.selected.modelId}.`
          : "No eligible candidate. Check entitlement, health and remaining quota."
      );
      setNotice("Failover preview calculated. No inference request was sent.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not calculate failover.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        compact
        title="Unified AI Platform"
        description="OpenCode and Hermes catalogues, account entitlements, quota and health records, and deterministic failover."
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-text-muted">
          <Badge variant="success" dot>
            Loopback-only
          </Badge>
          <span>Catalogue presence never grants access.</span>
          <Link href="/dashboard/providers" className="ml-2 underline underline-offset-4">
            Connect providers / OAuths
          </Link>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            loading={busy}
            onClick={() => void syncAccounts()}
          >
            Sync connected accounts
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="refresh-cw"
            disabled={loading || busy}
            onClick={() => void refresh()}
          >
            Refresh
          </Button>
        </div>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-error/40 bg-error/5 px-4 py-3 text-sm text-error"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-success/30 bg-success/5 px-4 py-3 text-sm text-success"
        >
          {notice}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          ["Models", data.models.length],
          ["OpenCode", data.models.filter((model) => model.ecosystem === "opencode").length],
          ["Hermes", data.models.filter((model) => model.ecosystem === "hermes").length],
          ["Accounts", data.accounts.length],
          ["Granted", data.entitlements.filter((entry) => entry.granted).length],
        ].map(([name, count]) => (
          <Card key={name} padding="sm">
            <p className="text-xs text-text-muted">{name}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{loading ? "…" : count}</p>
          </Card>
        ))}
      </div>

      <Card
        title="Import catalogue"
        subtitle="Import OpenCode or Hermes model metadata with provenance. Never include keys, cookies or session data."
      >
        <Textarea
          label="Catalogue JSON"
          mono
          rows={11}
          value={catalogueJson}
          onChange={(event) => setCatalogueJson(event.target.value)}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button disabled={busy || loading} loading={busy} onClick={() => void syncCatalogue()}>
            Sync public catalogues
          </Button>
          <Button
            disabled={busy || loading}
            variant="outline"
            onClick={() => void importCatalogue()}
          >
            Import catalogue JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setCatalogueJson(EXAMPLE)}
          >
            Load example
          </Button>
        </div>
      </Card>

      <Card
        title="Model catalogue"
        subtitle="Search the imported provider models. Free-tier budget and context metadata are shown when the source publishes them."
      >
        <Input
          label={`Search ${data.models.length.toLocaleString()} models`}
          value={modelSearch}
          onChange={(event) => setModelSearch(event.target.value)}
          placeholder="Search model, provider, ecosystem or access type…"
        />
        <p className="mt-2 text-xs text-text-muted">
          Showing {Math.min(filteredModels.length, 20).toLocaleString()} of{" "}
          {matchingModels.length.toLocaleString()} matches.
        </p>
        <div className="mt-3 max-h-80 divide-y divide-border overflow-y-auto">
          {filteredModels.slice(0, 20).map((model) => (
            <div key={model.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{model.displayName || model.id}</p>
                <p className="truncate text-xs text-text-muted">
                  {model.ecosystem} · {model.provider} · {model.id}
                </p>
                <p className="text-xs text-text-muted">
                  {model.monthlyTokenBudget ? `Budget ${model.monthlyTokenBudget} · ` : ""}
                  {model.contextWindow ? `Context ${model.contextWindow.toLocaleString()} · ` : ""}
                  {model.limits?.rpm != null ? `${model.limits.rpm} RPM · ` : ""}
                  {model.supportsVision ? "Vision · " : ""}
                  {model.supportsTools ? "Tools" : ""}
                </p>
              </div>
              <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs">
                {model.access}
              </span>
            </div>
          ))}
          {!filteredModels.length && (
            <p className="py-4 text-sm text-text-muted">No models match that search.</p>
          )}
        </div>
      </Card>

      <Card
        title="Classify model access"
        subtitle="Public metadata cannot prove account access. Set a model's access type only after checking the provider's terms and the connected account's actual entitlement."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Select
            label="Model"
            value={classificationModelId}
            onChange={(event) => {
              const next = data.models.find((model) => model.id === event.target.value);
              setClassificationModelId(event.target.value);
              setClassificationAccess(next?.access ?? "unknown");
              setClassificationTier(next?.requiredTier ?? "");
            }}
            options={filteredModels.map((model) => ({
              value: model.id,
              label: `${model.ecosystem} · ${model.displayName || model.id} · ${model.access}`,
            }))}
            placeholder="Choose model"
          />
          <Select
            label="Access classification"
            value={classificationAccess}
            onChange={(event) => setClassificationAccess(event.target.value)}
            options={[
              { value: "free", label: "Free tier" },
              { value: "subscription-required", label: "Subscription required" },
              { value: "api-paid", label: "API-paid" },
              { value: "unavailable", label: "Unavailable" },
              { value: "unknown", label: "Unknown" },
            ]}
          />
          {classificationAccess === "subscription-required" && (
            <Input
              label="Exact required tier"
              value={classificationTier}
              onChange={(event) => setClassificationTier(event.target.value)}
              placeholder="e.g. Pro"
            />
          )}
        </div>
        <div className="mt-3">
          <Button
            size="sm"
            disabled={
              busy ||
              !selectedClassificationModel ||
              (classificationAccess === "subscription-required" && !classificationTier.trim())
            }
            loading={busy}
            onClick={() => void classifyModel()}
          >
            Save access classification
          </Button>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Register provider account"
          subtitle="Usually automatic: connect OAuth/API providers on the Providers page, then use Sync connected accounts. This manual action is for edge cases."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Active provider connection"
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              options={data.connections.map((connection) => ({
                value: connection.id,
                label: `${connection.label} · ${connection.provider} · ${connection.testStatus || "not checked"}`,
              }))}
              placeholder="Choose an existing connection"
              disabled={!data.connections.length}
            />
            <Select
              label="Authentication method"
              value={authMode}
              onChange={(event) => setAuthMode(event.target.value)}
              options={[
                { value: "manual", label: "Manual verification" },
                { value: "documented-api-key", label: "Documented API key" },
                { value: "provider-supported-oauth", label: "Provider-supported OAuth" },
              ]}
            />
          </div>
          {selectedConnection && (
            <p className="mt-2 text-xs text-text-muted">
              Provider: {selectedConnection.provider} · Label: {selectedConnection.label} · Check:{" "}
              {selectedConnection.testStatus || "not checked"} · Backoff:{" "}
              {selectedConnection.backoffLevel}
              {selectedConnection.rateLimitedUntil
                ? ` · Rate-limited until ${new Date(selectedConnection.rateLimitedUntil).toLocaleString()}`
                : ""}
            </p>
          )}
          {!data.connections.length && (
            <p className="mt-2 text-xs text-text-muted">
              No active provider connections found. Add one in Providers first.
            </p>
          )}
          <div className="mt-3">
            <Button
              size="sm"
              disabled={busy || !selectedConnection}
              loading={busy}
              onClick={() =>
                selectedConnection &&
                void submit(
                  "accounts",
                  {
                    id: selectedConnection.id,
                    provider: selectedConnection.provider,
                    label: selectedConnection.label,
                    authMode,
                    enabled: true,
                  },
                  "Account saved."
                )
              }
            >
              Save account
            </Button>
          </div>
        </Card>

        <Card
          title="Grant entitlement"
          subtitle="Subscription-required models need the exact named tier. No access is inferred from a subscription."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Account"
              value={grantAccount}
              onChange={(event) => setGrantAccount(event.target.value)}
              options={data.accounts.map((account) => ({
                value: account.id,
                label: account.label,
              }))}
              placeholder="Choose account"
              disabled={!data.accounts.length}
            />
            <Select
              label="Model"
              value={grantModel}
              onChange={(event) => setGrantModel(event.target.value)}
              options={filteredModels.map((model) => ({
                value: model.id,
                label: `${model.ecosystem} · ${model.displayName || model.id} · ${model.access}`,
              }))}
              placeholder="Choose model"
              disabled={!data.models.length}
            />
            {selectedModel?.access === "subscription-required" && (
              <Input
                label={`Verified tier (required: ${selectedModel.requiredTier})`}
                value={grantTier}
                onChange={(event) => setGrantTier(event.target.value)}
              />
            )}
            <Input
              label="Verification source"
              value={grantSource}
              onChange={(event) => setGrantSource(event.target.value)}
            />
          </div>
          <div className="mt-3">
            <Button
              size="sm"
              disabled={
                busy ||
                !grantAccount ||
                !grantModel ||
                !grantSource.trim() ||
                (selectedModel?.access === "subscription-required" && !grantTier.trim())
              }
              loading={busy}
              onClick={() =>
                void submit(
                  "entitlements",
                  {
                    accountId: grantAccount,
                    modelId: grantModel,
                    granted: true,
                    ...(selectedModel?.access === "subscription-required"
                      ? { tier: grantTier.trim() }
                      : {}),
                    source: grantSource.trim(),
                  },
                  "Entitlement saved."
                )
              }
            >
              Grant access
            </Button>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card
          title="Record quota"
          subtitle="Manual observation. Live provider-specific quota snapshots are read automatically from OmniRoute when available."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Account"
              value={quotaAccount}
              onChange={(event) => setQuotaAccount(event.target.value)}
              options={data.accounts.map((account) => ({
                value: account.id,
                label: account.label,
              }))}
              placeholder="Choose account"
              disabled={!data.accounts.length}
            />
            <Input
              label="Requests remaining"
              type="number"
              min="0"
              value={requestsRemaining}
              onChange={(event) => setRequestsRemaining(event.target.value)}
            />
            <Input
              label="Tokens remaining"
              type="number"
              min="0"
              value={tokensRemaining}
              onChange={(event) => setTokensRemaining(event.target.value)}
            />
          </div>
          <div className="mt-3">
            <Button
              size="sm"
              disabled={busy || !selectedQuotaAccount}
              loading={busy}
              onClick={() =>
                void submit(
                  "quotas",
                  {
                    accountId: selectedQuotaAccount!.id,
                    provider: selectedQuotaAccount!.provider,
                    requestsRemaining: optionalNumber(requestsRemaining),
                    tokensRemaining: optionalNumber(tokensRemaining),
                  },
                  "Quota observation saved."
                )
              }
            >
              Save quota
            </Button>
          </div>
        </Card>

        <Card
          title="Record health"
          subtitle="Only verified healthy accounts are eligible. A successful inference also refreshes account health."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Account"
              value={healthAccount}
              onChange={(event) => setHealthAccount(event.target.value)}
              options={data.accounts.map((account) => ({
                value: account.id,
                label: account.label,
              }))}
              placeholder="Choose account"
              disabled={!data.accounts.length}
            />
            <Select
              label="Health state"
              value={healthState}
              onChange={(event) => setHealthState(event.target.value)}
              options={[
                { value: "healthy", label: "Healthy" },
                { value: "degraded", label: "Degraded" },
                { value: "unhealthy", label: "Unhealthy" },
                { value: "unknown", label: "Unknown" },
              ]}
            />
            <Input
              label="Consecutive failures"
              type="number"
              min="0"
              value={failures}
              onChange={(event) => setFailures(event.target.value)}
            />
          </div>
          <div className="mt-3">
            <Button
              size="sm"
              disabled={busy || !selectedHealthAccount}
              loading={busy}
              onClick={() =>
                void submit(
                  "health",
                  {
                    accountId: selectedHealthAccount!.id,
                    provider: selectedHealthAccount!.provider,
                    state: healthState,
                    consecutiveFailures: optionalNumber(failures) ?? 0,
                  },
                  "Health observation saved."
                )
              }
            >
              Save health
            </Button>
          </div>
        </Card>
      </div>

      <Card
        title="Inference playground"
        subtitle="Multi-turn chat with a system prompt and sampling controls. Requests use a verified, strictly pinned provider connection with bounded eligible-account retries."
      >
        <div className="grid gap-3">
          <Select
            label="Model"
            value={inferenceModelId}
            onChange={(event) => {
              if (event.target.value !== inferenceModelId) {
                setInferenceMessages([]);
                setInferenceOutput("");
                setInferenceMeta("");
              }
              setInferenceModelId(event.target.value);
            }}
            options={filteredModels.map((model) => ({
              value: model.id,
              label: `${model.ecosystem} · ${model.displayName || model.id} · ${model.access}${model.monthlyTokenBudget ? ` · ${model.monthlyTokenBudget}` : ""}`,
            }))}
            placeholder="Choose a model"
            disabled={!data.models.length}
          />
          <Textarea
            label="System prompt (optional)"
            rows={2}
            value={inferenceSystemPrompt}
            onChange={(event) => setInferenceSystemPrompt(event.target.value)}
            placeholder="Set the assistant behaviour for this conversation…"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Temperature (0–2)"
              type="number"
              min="0"
              max="2"
              step="0.1"
              value={inferenceTemperature}
              onChange={(event) => setInferenceTemperature(event.target.value)}
            />
            <Input
              label="Max output tokens"
              type="number"
              min="1"
              max="32768"
              value={inferenceMaxTokens}
              onChange={(event) => setInferenceMaxTokens(event.target.value)}
            />
          </div>
          {inferenceMessages.length > 0 && (
            <div className="rounded-lg border border-border p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  Conversation · {inferenceMessages.length / 2} turns
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setInferenceMessages([]);
                    setInferenceOutput("");
                    setInferenceMeta("");
                  }}
                >
                  Clear chat
                </Button>
              </div>
              <div className="max-h-80 space-y-3 overflow-y-auto">
                {inferenceMessages.map((message, index) => (
                  <div
                    key={`${index}-${message.role}`}
                    className="rounded-md bg-surface-secondary p-3"
                  >
                    <p className="mb-1 text-xs font-semibold uppercase text-text-muted">
                      {message.role}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          <Textarea
            label="Message"
            rows={3}
            value={inferencePrompt}
            onChange={(event) => setInferencePrompt(event.target.value)}
            placeholder="Write your next message…"
          />
          <div>
            <Button
              size="sm"
              disabled={
                busy ||
                !selectedInferenceModel ||
                !inferencePrompt.trim() ||
                !Number.isFinite(Number(inferenceTemperature)) ||
                Number(inferenceTemperature) < 0 ||
                Number(inferenceTemperature) > 2 ||
                !Number.isInteger(Number(inferenceMaxTokens)) ||
                Number(inferenceMaxTokens) < 1 ||
                Number(inferenceMaxTokens) > 32768
              }
              loading={busy}
              onClick={() => void runInference()}
            >
              Run inference
            </Button>
          </div>
          {inferenceOutput && (
            <div className="rounded-lg border border-border bg-surface-secondary p-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
                Response
              </p>
              <pre className="whitespace-pre-wrap break-words text-sm">{inferenceOutput}</pre>
              {inferenceMeta && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs text-text-muted">
                    Routing details
                  </summary>
                  <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-text-muted">
                    {inferenceMeta}
                  </pre>
                </details>
              )}
            </div>
          )}
        </div>
      </Card>

      <Card
        title="Failover preview"
        subtitle="A dry-run of the same bounded eligibility checks used by the inference endpoint."
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1">
            <Select
              label="Model"
              value={failoverModel}
              onChange={(event) => {
                setFailoverModel(event.target.value);
                setFailoverMessage("");
              }}
              options={data.models.map((model) => ({
                value: model.id,
                label: `${model.ecosystem} · ${model.id}`,
              }))}
              placeholder="Choose model"
              disabled={!data.models.length}
            />
          </div>
          <Button
            size="sm"
            disabled={busy || !failoverModel}
            loading={busy}
            onClick={() => void previewFailover()}
          >
            Preview selection
          </Button>
        </div>
        {failoverMessage && (
          <p className="mt-3 rounded-lg border border-border bg-surface-secondary p-3 text-sm">
            {failoverMessage}
          </p>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={`Catalogue (${data.models.length})`}>
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {data.models.map((model) => (
              <div
                key={model.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium">{model.id}</p>
                  <p className="text-xs text-text-muted">
                    {model.ecosystem} · {model.provider}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    variant={
                      model.access === "free"
                        ? "success"
                        : model.access === "unknown" || model.access === "unavailable"
                          ? "warning"
                          : "info"
                    }
                  >
                    {model.access}
                  </Badge>
                  {model.requiredTier && <Badge>{model.requiredTier}</Badge>}
                </div>
              </div>
            ))}
            {!data.models.length && (
              <p className="text-sm text-text-muted">No catalogue entries imported.</p>
            )}
          </div>
        </Card>
        <Card title={`Accounts (${data.accounts.length})`}>
          <div className="max-h-80 space-y-2 overflow-y-auto">
            {data.accounts.map((account) => (
              <div
                key={account.id}
                className="flex items-center justify-between gap-2 border-b border-border pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium">{account.label}</p>
                  <p className="break-all font-mono text-xs text-text-muted">{account.id}</p>
                  <p className="text-xs text-text-muted">
                    {account.provider} · {account.authMode}
                  </p>
                </div>
                <Badge variant={account.enabled ? "success" : "warning"}>
                  {account.enabled ? "Enabled" : "Disabled"}
                </Badge>
              </div>
            ))}
            {!data.accounts.length && (
              <p className="text-sm text-text-muted">No accounts registered.</p>
            )}
          </div>
        </Card>
      </div>

      <Card
        title={`Live provider quota (${data.liveQuotas.length})`}
        subtitle="Read-only snapshots from OmniRoute's existing provider quota fetchers. Stale readings are labelled; unreported windows remain unknown."
      >
        {data.liveQuotas.length ? (
          <div className="grid gap-3 md:grid-cols-2">
            {data.liveQuotas.map((entry) => (
              <div key={entry.accountId} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">
                    {entry.provider} · {entry.accountId}
                  </p>
                  <div className="flex gap-2">
                    <Badge variant={entry.fresh ? "success" : "warning"}>
                      {entry.fresh ? "fresh" : "stale"}
                    </Badge>
                    {entry.exhausted && <Badge variant="error">exhausted</Badge>}
                  </div>
                </div>
                {entry.windows.length ? (
                  <div className="mt-2 space-y-2">
                    {entry.windows.map((window) => (
                      <div
                        key={window.window}
                        className="flex flex-wrap justify-between gap-2 text-xs"
                      >
                        <span>{window.displayName}</span>
                        <span className="font-medium tabular-nums">
                          {window.fractionReported
                            ? `${window.remainingPercentage.toFixed(0)}% remaining`
                            : "remaining unknown"}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-text-muted">No reported quota windows.</p>
                )}
                <p className="mt-2 text-[11px] text-text-muted">
                  Observed {new Date(entry.fetchedAt).toLocaleString()}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-text-muted">
            No live provider quota snapshots are available yet. Existing OmniRoute quota fetchers
            populate this automatically when the provider supports it.
          </p>
        )}
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title={`Entitlements (${data.entitlements.length})`}>
          {data.entitlements.length ? (
            data.entitlements.map((entry) => (
              <p
                key={`${entry.accountId}:${entry.modelId}`}
                className="border-b border-border py-2 text-xs last:border-0"
              >
                <strong className="break-all">{entry.modelId}</strong>
                <br />
                {entry.accountId} · {entry.tier || "No tier"} ·{" "}
                {entry.granted ? "Granted" : "Denied"}
              </p>
            ))
          ) : (
            <p className="text-sm text-text-muted">No explicit grants.</p>
          )}
        </Card>
        <Card title={`Quotas (${data.quotas.length})`}>
          {data.quotas.length ? (
            data.quotas.map((entry) => (
              <p
                key={entry.accountId}
                className="border-b border-border py-2 text-xs last:border-0"
              >
                {entry.accountId}
                <br />
                Requests: {entry.requestsRemaining ?? "—"} · Tokens: {entry.tokensRemaining ?? "—"}
              </p>
            ))
          ) : (
            <p className="text-sm text-text-muted">No quota observations.</p>
          )}
        </Card>
        <Card title={`Health (${data.health.length})`}>
          {data.health.length ? (
            data.health.map((entry) => (
              <div
                key={entry.accountId}
                className="flex items-center justify-between gap-2 border-b border-border py-2 last:border-0"
              >
                <span className="text-xs">{entry.accountId}</span>
                <Badge
                  variant={
                    entry.state === "healthy"
                      ? "success"
                      : entry.state === "unknown"
                        ? "warning"
                        : "error"
                  }
                >
                  {entry.state}
                </Badge>
              </div>
            ))
          ) : (
            <p className="text-sm text-text-muted">No health observations.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
