import { createPublicKey, verify as verifySignature } from "node:crypto";
import { FREE_MODEL_BUDGETS } from "@omniroute/open-sse/config/freeModelCatalog.ts";
import { FREE_TIER_TOS } from "@omniroute/open-sse/config/freeTierCatalog.ts";
import { MODELS_DEV_PROVIDER_MAP, type ModelsDevData } from "@/lib/modelsDevSync/transform";
import { fetchModelsDev } from "@/lib/modelsDevSync";
import { omniRouteFetch } from "@omniroute/open-sse/mcp-server/internalFetch.ts";
import { getProviderById, resolveProviderId } from "@/shared/constants/providers";
import {
  importCatalogue,
  listActiveProviderConnections,
  type Ecosystem,
  type ModelEntry,
} from "./platform";

const FREE_REGIMES = new Set([
  "recurring-daily",
  "recurring-monthly",
  "recurring-credit",
  "recurring-uncapped",
  "keyless",
]);

type CatalogueInput = Omit<ModelEntry, "ecosystem">;

const FREELLMAPI_CATALOG_URL = "https://api.freellmapi.co/v1/latest";
const FREELLMAPI_CATALOG_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAq9yv4+3EeyMHKsfVYBhkcz1lYgIXSUeHNnN6tNgYX3k=
-----END PUBLIC KEY-----
`;
const MIN_FREELLMAPI_CATALOG_VERSION = "2026.06.07";

type SignedFreeModel = {
  platform: string;
  modelId: string;
  displayName: string;
  limits?: { rpm?: number | null; rpd?: number | null; tpm?: number | null; tpd?: number | null };
  monthlyTokenBudget?: string | null;
  contextWindow?: number | null;
  enabled: boolean;
  supportsVision?: boolean;
  supportsTools?: boolean;
  modality?: string;
  quirks?: Array<{ title?: string; body?: string }>;
  speedRank?: number;
  intelligenceRank?: number;
};

type SignedFreeCatalogue = {
  version: string;
  generatedAt: string;
  tier: "monthly" | "live";
  models: SignedFreeModel[];
};

export function verifyFreeLLMCatalogueSignature(
  bytes: Uint8Array,
  signature: string,
  publicKeyPem = FREELLMAPI_CATALOG_PUBLIC_KEY
): boolean {
  try {
    const key = createPublicKey({ key: publicKeyPem, format: "pem" });
    return verifySignature(null, Buffer.from(bytes), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

function isSignedFreeCatalogue(value: unknown): value is SignedFreeCatalogue {
  if (!value || typeof value !== "object") return false;
  const catalogue = value as Partial<SignedFreeCatalogue>;
  return (
    typeof catalogue.version === "string" &&
    catalogue.tier === "monthly" &&
    typeof catalogue.generatedAt === "string" &&
    Array.isArray(catalogue.models)
  );
}

export function buildSignedFreeCatalogues(
  catalogue: SignedFreeCatalogue
): Record<Ecosystem, CatalogueInput[]> {
  if (catalogue.version < MIN_FREELLMAPI_CATALOG_VERSION) {
    throw new Error(`FreeLLMAPI catalogue ${catalogue.version} is older than the bundled baseline`);
  }
  const observedAt = Number.isNaN(Date.parse(catalogue.generatedAt))
    ? new Date().toISOString()
    : catalogue.generatedAt;
  const output: Record<Ecosystem, Map<string, CatalogueInput>> = {
    opencode: new Map(),
    hermes: new Map(),
  };
  for (const row of catalogue.models) {
    if (
      !row ||
      typeof row.platform !== "string" ||
      typeof row.modelId !== "string" ||
      !row.modelId ||
      typeof row.displayName !== "string" ||
      (row.modality && row.modality !== "text")
    )
      continue;

    const mapped = MODELS_DEV_PROVIDER_MAP[row.platform] ?? [row.platform];
    const provider = resolveProviderId(mapped[0]);
    if (!getProviderById(provider)) continue;
    const tos = FREE_TIER_TOS[provider];
    const access =
      !row.enabled || tos === "avoid" ? "unavailable" : tos === "ambiguous" ? "unknown" : "free";
    const routeModel = `${provider}/${row.modelId}`;
    const idBase = routeModel;
    const quirks = (row.quirks ?? [])
      .slice(0, 2)
      .map((quirk) => [quirk.title, quirk.body].filter(Boolean).join(": "))
      .join(" | ");
    const entry: CatalogueInput = {
      id: "",
      provider,
      model: routeModel,
      displayName: row.displayName,
      access,
      limits: row.limits,
      monthlyTokenBudget: row.monthlyTokenBudget ?? null,
      contextWindow: row.contextWindow ?? null,
      speedRank: row.speedRank,
      intelligenceRank: row.intelligenceRank,
      supportsVision: row.supportsVision,
      supportsTools: row.supportsTools,
      provenance: {
        source: `FreeLLMAPI signed monthly catalogue v${catalogue.version}`,
        sourceUrl: FREELLMAPI_CATALOG_URL,
        observedAt,
        importedBy: "public-catalogue",
      },
      notes: [
        row.monthlyTokenBudget
          ? `Monthly budget: ${row.monthlyTokenBudget}`
          : "No monthly token budget published",
        tos === "ambiguous" ? "Provider ToS status is ambiguous; operator review required" : "",
        quirks,
      ]
        .filter(Boolean)
        .join(" · "),
    };
    for (const ecosystem of ["opencode", "hermes"] as const) {
      const id = `${ecosystem}:${idBase}`;
      output[ecosystem].set(id, { ...entry, id });
    }
  }
  return {
    opencode: [...output.opencode.values()],
    hermes: [...output.hermes.values()],
  };
}

async function fetchSignedFreeLLMCatalogue(): Promise<SignedFreeCatalogue> {
  const response = await fetch(FREELLMAPI_CATALOG_URL, {
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`FreeLLMAPI catalogue fetch failed [${response.status}]`);
  const signature = response.headers.get("x-catalog-signature");
  if (!signature) throw new Error("FreeLLMAPI catalogue response is missing its signature");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!verifyFreeLLMCatalogueSignature(bytes, signature)) {
    throw new Error("FreeLLMAPI catalogue signature verification failed; response discarded");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("FreeLLMAPI signed catalogue contains invalid JSON");
  }
  if (!isSignedFreeCatalogue(parsed)) {
    throw new Error("FreeLLMAPI signed catalogue has an unsupported shape or tier");
  }
  return parsed;
}

function curatedFreeModels(): Map<string, (typeof FREE_MODEL_BUDGETS)[number]> {
  const result = new Map<string, (typeof FREE_MODEL_BUDGETS)[number]>();
  for (const row of FREE_MODEL_BUDGETS) {
    if (
      row.tos !== "ok" ||
      !FREE_REGIMES.has(row.freeType) ||
      row.eligibilityGate ||
      row.gates?.some((gate) => gate !== "new-accounts-only")
    ) {
      continue;
    }
    result.set(`${row.provider}/${row.modelId}`, row);
  }
  return result;
}

function accessFor(
  provider: string,
  modelId: string,
  model: ModelsDevData[string]["models"][string],
  free: ReturnType<typeof curatedFreeModels>
): CatalogueInput["access"] {
  if (model.status?.toLowerCase() === "deprecated" || model.status?.toLowerCase() === "retired")
    return "unavailable";
  if (free.has(`${provider}/${modelId}`)) return "free";
  const input = model.cost?.input;
  const output = model.cost?.output;
  if ((typeof input === "number" && input > 0) || (typeof output === "number" && output > 0))
    return "api-paid";
  return "unknown";
}

/**
 * Build separate OpenCode and Hermes views over the same provider catalogue.
 * Access is deliberately conservative: models.dev pricing alone never proves
 * a free tier or subscription entitlement.
 */
export function buildPublicCatalogues(
  data: ModelsDevData,
  observedAt = new Date().toISOString(),
  activeProviderIds: string[] = []
): Record<Ecosystem, CatalogueInput[]> {
  const free = curatedFreeModels();
  const activeProviders = new Set(activeProviderIds.map(resolveProviderId));
  const output: Record<Ecosystem, Map<string, CatalogueInput>> = {
    opencode: new Map(),
    hermes: new Map(),
  };

  for (const [modelsDevProviderId, providerData] of Object.entries(data)) {
    if (!providerData || !providerData.models || typeof providerData.models !== "object") continue;
    const mapped = MODELS_DEV_PROVIDER_MAP[modelsDevProviderId] ?? [modelsDevProviderId];
    // models.dev pricing belongs to the direct API provider. Do not project it
    // onto subscription OAuth providers such as Codex or Claude Code.
    const canonicalTargets = [...new Set(mapped.map(resolveProviderId))];
    const directProvider = canonicalTargets[0];
    const targets = canonicalTargets.filter(
      (provider, index) =>
        Boolean(getProviderById(provider)) && (index === 0 || activeProviders.has(provider))
    );

    for (const [_modelId, model] of Object.entries(providerData.models)) {
      if (!model || typeof model.id !== "string" || !model.id || typeof model.name !== "string")
        continue;
      for (const provider of targets) {
        const id = `${provider}/${model.id}`;
        const isDirectApiProvider = provider === directProvider;
        const curated = isDirectApiProvider ? free.get(id) : undefined;
        const entry: CatalogueInput = {
          id,
          provider,
          model: id,
          displayName: model.name,
          access: isDirectApiProvider ? accessFor(provider, model.id, model, free) : "unknown",
          contextWindow: model.limit?.context ?? null,
          supportsVision: model.modalities?.input?.includes("image") ?? false,
          supportsTools: model.tool_call ?? false,
          provenance: {
            source: isDirectApiProvider
              ? "models.dev public model catalogue + OmniRoute curated free-tier evidence"
              : "models.dev model identifiers mapped to an active OAuth provider; API pricing not inherited",
            sourceUrl: "https://models.dev/",
            observedAt,
            importedBy: "public-catalogue",
          },
          notes: !isDirectApiProvider
            ? "OAuth-backed provider alias. Models.dev API pricing does not prove subscription access or model availability; verify the exact account entitlement."
            : curated
              ? `Curated free tier; ${curated.freeType}. Provider terms and quota still apply.`
              : "Access is not inferred from catalogue presence. Verify account entitlement before granting access.",
        };
        for (const ecosystem of ["opencode", "hermes"] as const) {
          const ecosystemId = `${ecosystem}:${id}`;
          output[ecosystem].set(ecosystemId, { ...entry, id: ecosystemId });
        }
      }
    }
  }

  // Preserve curated free endpoints that are not represented by models.dev.
  for (const [providerModel, row] of free) {
    const slash = providerModel.indexOf("/");
    const provider = providerModel.slice(0, slash);
    const modelId = providerModel.slice(slash + 1);
    const entry: CatalogueInput = {
      id: "",
      provider,
      model: providerModel,
      displayName: row.displayName,
      access: "free",
      provenance: {
        source: "OmniRoute curated free-tier catalogue",
        sourceUrl:
          "https://github.com/x-sorry/OmniRoute/blob/x-sorry/unified-platform/open-sse/config/freeModelCatalog.data.ts",
        observedAt,
        importedBy: "public-catalogue",
      },
      notes: `Curated free tier; ${row.freeType}. Provider terms and quota still apply.`,
    };
    for (const ecosystem of ["opencode", "hermes"] as const) {
      const id = `${ecosystem}:${provider}/${modelId}`;
      if (!output[ecosystem].has(id)) output[ecosystem].set(id, { ...entry, id });
    }
  }

  return {
    opencode: [...output.opencode.values()],
    hermes: [...output.hermes.values()],
  };
}

export async function syncPublicCatalogues(): Promise<{
  opencode: number;
  hermes: number;
  freeLLMApi: number;
  modelsDev: number;
  connectedProviders: number;
  freeLLMApiVersion?: string;
  observedAt: string;
  warnings: string[];
}> {
  const observedAt = new Date().toISOString();
  const connections = listActiveProviderConnections();
  const activeProviders = new Set(
    connections.map((connection) => resolveProviderId(connection.provider))
  );
  const [modelsDevResult, freeFeedResult] = await Promise.allSettled([
    fetchModelsDev(),
    fetchSignedFreeLLMCatalogue(),
  ]);
  const catalogues: Record<Ecosystem, CatalogueInput[]> = { opencode: [], hermes: [] };
  const warnings: string[] = [];
  let modelsDevCount = 0;
  let freeLLMApiCount = 0;
  let freeLLMApiVersion: string | undefined;

  if (modelsDevResult.status === "fulfilled") {
    const modelsDevCatalogues = buildPublicCatalogues(
      modelsDevResult.value,
      observedAt,
      connections.map((connection) => connection.provider)
    );
    catalogues.opencode.push(...modelsDevCatalogues.opencode);
    catalogues.hermes.push(...modelsDevCatalogues.hermes);
    modelsDevCount = modelsDevCatalogues.opencode.length;
  } else {
    warnings.push("models.dev unavailable; its metadata was skipped.");
  }

  if (freeFeedResult.status === "fulfilled") {
    try {
      const signed = freeFeedResult.value;
      const signedCatalogues = buildSignedFreeCatalogues(signed);
      for (const ecosystem of ["opencode", "hermes"] as const) {
        const merged = new Map(catalogues[ecosystem].map((entry) => [entry.id, entry]));
        // The signed monthly feed is authoritative for free-tier access and limits.
        for (const entry of signedCatalogues[ecosystem]) merged.set(entry.id, entry);
        catalogues[ecosystem] = [...merged.values()];
      }
      freeLLMApiCount = signedCatalogues.opencode.length;
      freeLLMApiVersion = signed.version;
    } catch {
      warnings.push(
        "FreeLLMAPI signed feed was verified but did not pass version/schema checks; no feed data was applied."
      );
    }
  } else {
    warnings.push(
      "FreeLLMAPI signed feed unavailable or failed verification; no feed data was applied."
    );
  }

  const free = curatedFreeModels();
  // Add models exposed by connected OmniRoute providers, including OAuth-only
  // catalogues that public model feeds cannot classify.
  if (activeProviders.size > 0)
    try {
      const native = await omniRouteFetch("/v1/models");
      const rows =
        native && typeof native === "object" && Array.isArray((native as { data?: unknown }).data)
          ? (native as { data: Array<Record<string, unknown>> }).data
          : [];
      for (const row of rows) {
        if (typeof row.id !== "string" || !row.id) continue;
        const slash = row.id.indexOf("/");
        const rawProvider =
          typeof row.provider === "string" ? row.provider : slash > 0 ? row.id.slice(0, slash) : "";
        const provider = resolveProviderId(rawProvider);
        if (!provider || !activeProviders.has(provider)) continue;
        const rawModel = slash > 0 ? row.id.slice(slash + 1) : row.id;
        const routeModel = `${provider}/${rawModel}`;
        const curated = free.get(routeModel);
        for (const ecosystem of ["opencode", "hermes"] as const) {
          const id = `${ecosystem}:${routeModel}`;
          if (catalogues[ecosystem].some((entry) => entry.id === id)) continue;
          catalogues[ecosystem].push({
            id,
            provider,
            model: routeModel,
            displayName: typeof row.name === "string" ? row.name : routeModel,
            access: curated ? "free" : "unknown",
            provenance: {
              source: "OmniRoute connected-provider model registry",
              observedAt,
              importedBy: "provider-api",
            },
            notes: curated
              ? `Curated free tier; ${curated.freeType}. Provider terms and quota still apply.`
              : "Connected-provider model. Subscription/API access must be verified explicitly.",
          });
        }
      }
    } catch {
      warnings.push(
        "Connected-provider model discovery was unavailable; public catalogues were retained."
      );
    }

  if (!catalogues.opencode.length && !catalogues.hermes.length) {
    throw new Error(
      "All catalogue sources failed and no connected-provider models were discovered."
    );
  }
  const opencode = importCatalogue("opencode", catalogues.opencode);
  const hermes = importCatalogue("hermes", catalogues.hermes);
  return {
    opencode: opencode.length,
    hermes: hermes.length,
    freeLLMApi: freeLLMApiCount,
    modelsDev: modelsDevCount,
    connectedProviders: activeProviders.size,
    freeLLMApiVersion,
    observedAt,
    warnings,
  };
}
