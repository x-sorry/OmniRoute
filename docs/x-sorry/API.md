# x-sorry unified API

OmniRoute's existing inference API surface remains the data plane. This extension adds a
control plane under /api/x-sorry/v1 for the separate OpenCode and Hermes catalogues,
provider-account metadata, explicit access entitlements, quota/health state and deterministic
failover decisions. It uses OmniRoute's management-auth policy and is strictly loopback-only.
On a first-run install before a dashboard password is configured, loopback is the effective
access boundary; once login is configured, standard management authentication applies. It
does not replace or duplicate the existing chat/completions or messages execution endpoints.

- GET/POST catalogue (separate OpenCode and Hermes imports)
- GET connections (active provider metadata and health status only; credential columns are never returned)
- GET/POST accounts
- GET/POST entitlements
- GET/POST quotas (manual records plus read-only live snapshots from OmniRoute's existing quota cache; freshness and unknown windows are explicit)

`GET /quotas` returns operator-entered `items` and a `live` array sourced from existing provider quota fetchers and persisted snapshots. It does not trigger provider requests. Each live record includes its observation time, five-minute freshness flag, exhaustion state and reported windows; a window marked unreported is shown as unknown, never as zero remaining.

- GET/POST health
- POST failover

Access values: free, subscription-required (exact requiredTier), api-paid, unavailable,
unknown. Catalogue presence never implies callable access. Callable requires an enabled
account and an explicit account-scoped entitlement. A catalogue model id must exactly
match the model identifier sent to OmniRoute's inference API. Account ids must match an active OmniRoute provider connection id; the API verifies the id and canonical provider against the provider-connection table before saving. The dashboard lists active connections using non-secret metadata only. Account providers must also match the model provider.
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
      "id": "provider/model-id",
      "provider": "provider",
      "model": "model-id",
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
example, `POST /api/x-sorry/v1/entitlements` with `{"accountId":"a1","modelId":"provider/model-id","granted":true,"tier":"Pro","source":"operator verified"}`. Unknown or unavailable catalogue rows are never selected for failover.

Registry data is stored in SQLite through the domain persistence module and a versioned
migration. Catalogue model IDs are entitlement-gated in upstream provider-credential
selection; models not imported into either catalogue retain normal OmniRoute routing.
OmniRoute's existing provider health, quota and retry systems remain responsible for the
inference data plane. The live quota panel reads OmniRoute's existing provider quota cache and persisted snapshots; it does not issue extra provider requests. `POST /failover` uses the explicit x-sorry entitlement, quota and healthy-state records, and additionally rejects native provider connections that are inactive, marked non-active, currently rate-limited, or have an exhausted live quota snapshot. The preview remains bounded and deterministic. Neither the preview nor the x-sorry registry replaces OmniRoute's existing inference retry engine. The operator dashboard is available at `/dashboard/api-endpoints/x-sorry`. Additional catalogue source adapters and execution-time failover orchestration remain future work. This is a usable local control-plane slice, not yet a complete replacement for every feature in either upstream project.
