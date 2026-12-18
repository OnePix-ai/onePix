import { expect, it } from "vitest";
import { arkAgentPlanManualModelDescriptor, arkAgentPlanPendingModelDescriptor, createProfileFromTemplate, modelCapabilityFingerprint, ProviderConcurrencyRegistry } from "../src/index.js";
import { ArkAgentPlanModelCatalogClient, parseArkAgentPlanModelCatalog } from "../src/ark-agent-plan/model-catalog.js";
import type { ProviderHttpRequestInput } from "../src/http/contracts.js";

const profile = () => ({ ...createProfileFromTemplate({ alias: "Plan", profile_id: "provider_profile_01j00000000000000000000000", template_id: "volcengine-agent-plan" }), model_catalog_credential_ref: "credential_01j00000000000000000000001" });
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
it.each([["glm-5.4", 1_024_000], ["minimax-m4", 1_049_000], ["deepseek-v4.1-flash-1214", 1_024_000]] as const)(
  "refreshes the exact multimodal %s while keeping unreviewed variants pending", (modelId, contextWindow) => {
    const current = profile();
    const previous = { ...current, models: [arkAgentPlanManualModelDescriptor(modelId, "text")] };
    const variant = `${modelId}-future`;
    const rows = parseArkAgentPlanModelCatalog(bytes({ Datas: [{ ModelID: modelId }, { ModelID: variant }] }), previous);
    const known = rows.find(row => row.model_id === modelId);
    expect(known).toMatchObject({ verified: true, capabilities: ["text", "vision"], input_modalities: ["text", "image"], output_modalities: ["text", "json"], context_window_tokens: contextWindow });
    expect(known).toEqual(current.models.find(row => row.model_id === modelId));
    expect(rows.find(row => row.model_id === variant)).toMatchObject({ catalog_status: "pending", capabilities: [] });
  },
);

it("retains explicit MiniMax text settings through catalog promotion and repeat refresh", () => {
  const current = profile();
  const modelId = "minimax-m4";
  const preset = current.models.find(row => row.model_id === modelId)!;
  const preferences = { context_window_tokens: 65_536, reasoning_capability: { schema_version: 1, dialect: "provider-default" } } as const;
  const before = { ...arkAgentPlanManualModelDescriptor(modelId, "text"), ...preferences };
  const configured = { ...before, capability_observations: [{
    schema_version: 1, feature: "json_object", state: "supported", source: "probe", reason: "verified-json-object",
    observed_at: "2026-10-22T00:00:00.000Z", execution_fingerprint: modelCapabilityFingerprint(current, before),
  }] } as const;
  const listed = bytes({ Datas: [{ ModelID: modelId }] });
  const refreshed = parseArkAgentPlanModelCatalog(listed, { ...current, models: [configured] });
  expect(refreshed.find(row => row.model_id === modelId)).toEqual({ ...preset, ...preferences });
  expect(parseArkAgentPlanModelCatalog(listed, { ...current, models: refreshed })).toEqual(refreshed);
  expect(configured.capability_observations).toHaveLength(1);
});

it.each([
  ["doubao-seed-2-1-pro-260915", "doubao-seed-2-1-lite-260915", "doubao-seed-2-1-pro-991231"],
  ["deepseek-v4-1-flash-261214", "deepseek-v4-1-flash-economy-261214", "deepseek-v4-1-flash-991231"],
])("recognizes the dated ID %s returned by ListArkAgentPlanModel without guessing future snapshots", (...ids) => {
  const listed = bytes({ Result: { Datas: ids.map(ModelID => ({ModelID})) } });
  const rows = parseArkAgentPlanModelCatalog(listed, profile());
  for (const id of ids.slice(0, 2)) {
    expect(rows.find(m => m.model_id === id)).toMatchObject({
      capabilities: ["text", "vision"], input_modalities: ["text", "image"], verified: true,
    });
  }
  expect(rows.find(m => m.model_id === ids[2])?.catalog_status).toBe("pending");
});

it("reads the complete official Edition catalog with its separate signing credential without a chat request", async () => {
  const requests: ProviderHttpRequestInput[] = [], current = profile(), clock = { now: () => 1000, setTimeout: () => 1, clearTimeout() {} };
  const client = new ArkAgentPlanModelCatalogClient(current, { clock, concurrency: new ProviderConcurrencyRegistry(clock), snapshot_id: `provider_snapshot_${"a".repeat(64)}`, http: { request: async request => { requests.push(request); return { status: 200, headers: {}, body: bytes({ Result: { Datas: [{ ModelID: "future-unknown" }, { ModelID: current.models[0]!.model_id }] } }) }; } } });
  const result = await client.refreshModels(new AbortController().signal);
  expect(requests).toHaveLength(1);expect(requests[0]).toMatchObject({ origin: "https://ark.cn-beijing.volcengineapi.com", path: "/", method: "POST", operation: "read", query: { Action: "ListArkAgentPlanModel", Version: "2024-01-01" }, json: { Edition: "personal" }, redirectPolicy: "reject", credential: { credential_ref: current.model_catalog_credential_ref, placements: [{ kind: "volcengine-v4-hmac-sha256" }], purpose: { authorization: "volcengine-access-secret", kind: "provider-model-catalog", profile_id: current.profile_id, provider_id: "volcengine-agent-plan" } } });
  expect(result.find(model => model.model_id === "future-unknown")).toMatchObject({ capabilities: [], input_modalities: [], output_modalities: [], catalog_status: "pending", verified: false });
  expect(result.map(model => model.model_id)).toEqual([...new Set([...current.models.map(model => model.model_id), "future-unknown"])].sort());
});
it("upgrades a previously text-only DeepSeek on refresh and retains custom settings without inferring vision from aliases", () => {
  const current = profile();
  const model_id = "deepseek-v4.1-flash";
  const previous = {
    ...current.models.find(model => model.model_id === model_id)!,
    capabilities: ["text"] as const, input_modalities: ["text"] as const, context_window_tokens: 65_536,
  };
  const models = parseArkAgentPlanModelCatalog(bytes({ Datas: [{ ModelID: model_id }] }), {...current, models: [previous]});
  expect(models.find(model => model.model_id === model_id)).toMatchObject({
    capabilities: ["text", "vision"], input_modalities: ["text", "image"], context_window_tokens: 65_536,
  });
  for (const id of ["glm-latest", "glm-5.3", "kimi-latest", "deepseek-v4-pro", "deepseek-v4-flash"]) {
    expect(models.find(model => model.model_id === id)?.capabilities).toEqual(["text"]);
  }
});
it("preserves configured models and parses the direct official response without inventing capabilities", () => {
  const current = profile(), result = parseArkAgentPlanModelCatalog(bytes({ Datas: [{ ModelID: "new-model" }, { ModelID: "new-model" }] }), current);
  expect(result.filter(model => model.model_id === "new-model")).toHaveLength(1);
  for (const configured of current.models) expect(result).toContainEqual(configured);
});
it("replaces stale manual rows with the supported catalog and its current discoveries", () => {
  const current = profile();
  const result = parseArkAgentPlanModelCatalog(bytes({ Datas: [{ ModelID: "new-model" }] }), {
    ...current,
    models: [arkAgentPlanPendingModelDescriptor("unlisted-manual-model")],
  });
  expect(result).toContainEqual(current.models[0]);
  expect(result).toContainEqual(arkAgentPlanPendingModelDescriptor("new-model"));
  expect(result.map(({ model_id }) => model_id)).not.toContain("unlisted-manual-model");
});
it("promotes newly supported Plan IDs while keeping retired IDs non-runnable", () => {
  const current = profile();
  const supported = [
    ["doubao-seedream-5.0-pro", "image"],
    ["doubao-seedream-5.5", "image"],
    ["doubao-seedance-2.5-flash", "video"],
    ["glm-latest", "text"],
    ["kimi-latest", "text"],
  ] as const;
  const ids = [...supported.map(([id]) => id), "kimi-k2.7-code"];
  const result = parseArkAgentPlanModelCatalog(bytes({ Datas: ids.map(ModelID => ({ ModelID })) }), {
    ...current, models: ids.map(id => id === "doubao-seedream-5.5"
      ? arkAgentPlanManualModelDescriptor(id, "text")
      : arkAgentPlanPendingModelDescriptor(id)),
  });
  for (const [model_id, capability] of supported) {
    expect(result.find(model => model.model_id === model_id)).toMatchObject({ model_id, capabilities: [capability], verified: true });
  }
  expect(result.find(model => model.model_id === "kimi-k2.7-code")).toEqual(arkAgentPlanPendingModelDescriptor("kimi-k2.7-code"));
});
it("retains an explicit route for the same unfamiliar model when the catalog refreshes", () => {
  const manual = arkAgentPlanManualModelDescriptor("new-manual-image", "image");
  const result = parseArkAgentPlanModelCatalog(bytes({ Datas: [{ ModelID: manual.model_id }, { ModelID: "other-unfamiliar-model" }] }), {
    ...profile(), models: [manual],
  });
  expect(result).toContainEqual(manual);
  expect(result).toContainEqual(arkAgentPlanPendingModelDescriptor("other-unfamiliar-model"));
});
it("omits unsupported vector models when the remote Plan list includes them", () => {
  const current = profile();
  const result = parseArkAgentPlanModelCatalog(bytes({ Datas: [
    { ModelID: "doubao-embedding-vision" },
    { ModelID: "doubao-embedding-vision-251215" },
    { ModelID: current.models[0]!.model_id },
  ] }), current);
  expect(result.some(model => model.model_id.startsWith("doubao-embedding-vision"))).toBe(false);
  expect(result).toContainEqual(current.models[0]);
});
it("omits realtime model families from both discovered and previously configured catalog hints", () => {
  const current = profile();
  const unsupported = ["future-realtime-audio", "vendor/gpt-Realtime-preview", "new-embedding-model"];
  const configured = { ...current, models: [...current.models, { ...current.models[0]!, model_id: unsupported[0]! }] };
  const result = parseArkAgentPlanModelCatalog(bytes({ Datas: [...unsupported.map(ModelID => ({ ModelID })), { ModelID: current.models[0]!.model_id }] }), configured);
  expect(result.map(model => model.model_id)).not.toEqual(expect.arrayContaining(unsupported));
  for (const modelId of unsupported) expect(result.some(model => model.model_id === modelId)).toBe(false);
  expect(result).toContainEqual(current.models[0]);
});
it.each([{ ResponseMetadata: { Error: { Code: "AccessDenied", Message: "private response" } }, Datas: [{ ModelID: "x" }] }, {}, { Datas: [] }, { Datas: [{ ModelID: "" }] }, { Datas: [{ ModelID: "ok" }], Result: { Datas: [{ ModelID: "different" }] } }])("rejects incomplete or error catalog responses without clearing models: %j", response => {
  expect(() => parseArkAgentPlanModelCatalog(bytes(response), profile())).toThrow();
});
