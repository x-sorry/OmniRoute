# x-sorry unified API

This extension adds a control plane and a management-authenticated inference playground under
/api/x-sorry/v1. It maintains separate OpenCode and Hermes catalogues, mirrors connected
provider-account metadata without reading credential fields, requires explicit account/model
entitlements, and uses OmniRoute's existing inference API with a strict connection pin for
each attempt. All management routes remain behind OmniRoute's management-auth policy and
should stay on the local trusted interface.

- GET/POST catalogue (separate OpenCode and Hermes imports)
- POST catalogue/sync (models.dev metadata, the FreeLLMAPI signed monthly feed verified with pinned Ed25519 key, curated free-tier evidence, and connected-provider models)
- GET connections (active provider metadata only; credential columns are never returned)
- GET/POST accounts and POST accounts/sync (mirror active OmniRoute connections)
- GET/POST entitlements
- GET/POST quotas (manual records plus read-only live snapshots from OmniRoute's existing quota cache; freshness and unknown windows are explicit)
- GET/POST health
- POST failover (bounded dry-run selection)
- POST inference (OpenAI Chat Completions request with multi-turn messages, system prompt, temperature, top-p, presence/frequency penalties, stop sequences, seed and output-token limit; strict connection pinning and bounded account retry; returns x_sorry routing metadata)

`GET /quotas` returns operator-entered `items` and a `live` array sourced from existing provider quota fetchers and persisted snapshots. It does not trigger provider requests. Each live record includes its observation time, five-minute freshness flag, exhaustion state and reported windows; a window marked unreported is shown as unknown, never as zero remaining.

Access values: free, subscription-required (exact requiredTier), api-paid, unavailable,
unknown. Catalogue presence never implies callable access. Callable requires an enabled
account and an explicit account-scoped entitlement. The namespaced catalogue model id is sent to the x-sorry inference endpoint; it resolves to the separate `model` provider/model identifier for OmniRoute's native inference API. Account ids must match an active OmniRoute provider connection id; the API verifies the id and canonical provider against the provider-connection table before saving. The dashboard lists active connections using non-secret metadata only. Account providers must also match the model provider.
Unknown and unavailable are blocked. Every imported catalogue record carries provenance.
Authentication must use OmniRoute's existing documented provider authentication flow;
credentials are not accepted in these resource payloads. Keep the management API behind a
trusted local interface; do not expose it through a public reverse proxy or tunnel.

Example catalogue import (send to `POST /api/x-sorry/v1/catalogue`):

```json
{
  "ecosystem": "opencode",
  "items": [
    {
      "id": "opencode:provider/model-id",
      "provider": "provider",
      "model": "provider/model-id",
      "access": "subscription-required",
      "requiredTier": "Pro",
      "provenance": {
        "source": "official public catalogue",
        "sourceUrl": "https://provider.example/models",
        "observedAt": "2026-12-02T00:00:00.000Z",
        "importedBy": "public-catalogue"
      }
    }
  ]
}
```

Then create an account record using only a non-secret label and supported auth mode.
For routing enforcement, `accounts.id` must be the existing OmniRoute provider-connection
ID and `accounts.provider` must match its canonical provider ID. Do not put API keys, OAuth
tokens, cookies or other secrets in this registry. Record a separately verified entitlement
for that exact account/model pair, and record quota and health observations. An account with no explicit, unexpired entitlement is not
callable. For `subscription-required` entries, the entitlement's `tier` must exactly match
`requiredTier`; a different or missing tier is rejected and is also blocked at runtime. For
example, `POST /api/x-sorry/v1/entitlements` with `{"accountId":"a1","modelId":"opencode:provider/model-id","granted":true,"tier":"Pro","source":"operator verified"}`. Unknown or unavailable catalogue rows are never selected for failover.

Registry data is stored in SQLite through the domain persistence module and a versioned
migration. The x-sorry inference endpoint enforces catalogue access, account entitlements,
health and quota checks before each pinned provider request. Existing direct OmniRoute API
endpoints are unchanged and continue to follow OmniRoute's native API-key and routing
policies; they do not consult the x-sorry registry.
The catalogue sync imports public models.dev metadata, the FreeLLMAPI signed monthly feed
(verified against its pinned Ed25519 public key over the exact response bytes), exact
OmniRoute curated free-tier evidence and models exposed by active connected providers.
The FreeLLMAPI premium/live feed is never requested. Zero price or catalogue presence alone
never proves free access. OAuth-only provider models are imported as unknown until explicitly
classified by the operator. Providers flagged avoid or ambiguous by OmniRoute's free-tier
terms registry remain blocked at runtime even if an operator attempts to grant them.

The live quota panel reads OmniRoute's existing provider quota cache and persisted snapshots;
it does not issue extra provider requests. `POST /failover` is a bounded dry-run. `POST
/inference` performs a real non-streaming chat completion, pins each attempt to one exact
provider connection using OmniRoute's documented `x-omniroute-connection` header, and
retries only other accounts that independently satisfy the same model entitlement and
health/quota checks. A failed account is marked degraded; a successful account is marked
healthy. The dashboard is available at `/dashboard/api-endpoints/x-sorry`; connect OAuth/API
providers through the existing Providers page, then sync connected accounts and verify each
model/account entitlement before use. The inference endpoint is management-authenticated and
must remain on the trusted local interface.
