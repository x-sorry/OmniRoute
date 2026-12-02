import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  buildPublicCatalogues,
  buildSignedFreeCatalogues,
  verifyFreeLLMCatalogueSignature,
} from "@/lib/x-sorry/catalogueAdapters";

test("public catalogue adapter keeps zero-price models unknown and separates ecosystems", () => {
  const catalogues = buildPublicCatalogues(
    {
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-test": {
            id: "gpt-test",
            name: "GPT Test",
            cost: { input: 0, output: 0 },
          },
          "gpt-paid-test": {
            id: "gpt-paid-test",
            name: "GPT Paid Test",
            cost: { input: 1, output: 2 },
          },
        },
      },
    },
    "2026-12-02T00:00:00.000Z"
  );

  const freeLooking = catalogues.opencode.find((entry) => entry.id === "opencode:openai/gpt-test");
  const paid = catalogues.opencode.find((entry) => entry.id === "opencode:openai/gpt-paid-test");
  const hermes = catalogues.hermes.find((entry) => entry.id === "hermes:openai/gpt-test");

  assert.equal(freeLooking?.access, "unknown");
  assert.equal(paid?.access, "api-paid");
  assert.equal(hermes?.access, "unknown");
  assert.equal(freeLooking?.model, "openai/gpt-test");
  assert.equal(hermes?.model, "openai/gpt-test");
  assert.equal(freeLooking?.provenance.importedBy, "public-catalogue");
});

test("FreeLLMAPI catalogue signature verification uses the exact signed bytes", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const bytes = Buffer.from('{"version":"2026.12.02","tier":"monthly"}');
  const signature = sign(null, bytes, privateKey).toString("base64");
  assert.equal(
    verifyFreeLLMCatalogueSignature(
      bytes,
      signature,
      publicKey.export({ type: "spki", format: "pem" }).toString()
    ),
    true
  );
  assert.equal(
    verifyFreeLLMCatalogueSignature(
      Buffer.from(bytes.toString() + " "),
      signature,
      publicKey.export({ type: "spki", format: "pem" }).toString()
    ),
    false
  );
});

test("signed FreeLLMAPI monthly rows preserve limits and require ToS clearance", () => {
  const catalogues = buildSignedFreeCatalogues({
    version: "2026.12.02",
    tier: "monthly",
    generatedAt: "2026-12-02T07:03:01.815Z",
    models: [
      {
        platform: "groq",
        modelId: "llama-3.3-test",
        displayName: "Llama 3.3 test",
        enabled: true,
        monthlyTokenBudget: "~3M",
        contextWindow: 131072,
        limits: { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
        supportsTools: true,
      },
      {
        platform: "agy",
        modelId: "blocked-model",
        displayName: "Blocked provider model",
        enabled: true,
      },
    ],
  });
  const entry = catalogues.opencode.find((model) => model.id === "opencode:groq/llama-3.3-test");
  assert.equal(entry?.access, "free");
  assert.equal(entry?.monthlyTokenBudget, "~3M");
  assert.equal(entry?.limits?.rpm, 30);
  assert.equal(entry?.supportsTools, true);
  const blocked = catalogues.opencode.find((model) => model.id === "opencode:agy/blocked-model");
  assert.equal(blocked?.access, "unavailable");
  assert.equal(
    catalogues.hermes.find((model) => model.id === "hermes:groq/llama-3.3-test")?.id,
    "hermes:groq/llama-3.3-test"
  );
});

test("connected Codex and Claude OAuth aliases receive unknown access, never API pricing", () => {
  const catalogues = buildPublicCatalogues(
    {
      openai: {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-oauth-test": {
            id: "gpt-oauth-test",
            name: "GPT OAuth test",
            cost: { input: 1, output: 2 },
          },
        },
      },
      anthropic: {
        id: "anthropic",
        name: "Anthropic",
        models: {
          "claude-oauth-test": {
            id: "claude-oauth-test",
            name: "Claude OAuth test",
            cost: { input: 1, output: 2 },
          },
        },
      },
    },
    "2026-12-02T00:00:00.000Z",
    ["codex", "claude"]
  );

  assert.equal(
    catalogues.opencode.find((entry) => entry.id === "opencode:openai/gpt-oauth-test")?.access,
    "api-paid"
  );
  assert.equal(
    catalogues.opencode.find((entry) => entry.id === "opencode:codex/gpt-oauth-test")?.access,
    "unknown"
  );
  assert.equal(
    catalogues.opencode.find((entry) => entry.id === "opencode:anthropic/claude-oauth-test")
      ?.access,
    "api-paid"
  );
  assert.equal(
    catalogues.opencode.find((entry) => entry.id === "opencode:claude/claude-oauth-test")?.access,
    "unknown"
  );
});
