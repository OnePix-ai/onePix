import { modelDescriptorSchema, modelIdSchema, ProviderOperationError, type ModelDescriptor, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { z } from "zod";
import { assertProfileMatchesTemplate } from "../catalog/profile-template.js";
import { createProviderFailure } from "../core/failure.js";
import { snapshotLlmAdapterDependencies, type LlmAdapterDependencies } from "../llm/adapter.js";
import { parseBoundedProviderJson } from "../llm/response.js";
import { arkAgentPlanModels, ARK_AGENT_PLAN_CATALOG_VERSION } from "./catalog.js";

const entries = z.array(z.object({ ModelID: modelIdSchema.refine(value => value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value)) }).passthrough()).min(1).max(10000);
// These models have no production consumer in onePix. Refresh must not revive
// their retired integration as either an executable or pending catalog entry.
const retiredVectorModels = new Set(["doubao-embedding-vision", "doubao-embedding-vision-251215"]);

/** Listing proves membership only. Unknown model IDs never inherit executable capabilities. */
export function parseArkAgentPlanModelCatalog(body: Uint8Array, profile: SafeProviderProfileV4): readonly ModelDescriptor[] {
  try {
    const parsed = z.object({ Datas: z.unknown().optional(), Result: z.object({ Datas: z.unknown().optional(), Error: z.unknown().optional() }).passthrough().optional(), ResponseMetadata: z.object({ Error: z.unknown().optional() }).passthrough().optional(), Error: z.unknown().optional() }).passthrough().parse(parseBoundedProviderJson(body));
    if (parsed.Error !== undefined || parsed.ResponseMetadata?.Error !== undefined || parsed.Result?.Error !== undefined || parsed.Datas !== undefined && parsed.Result?.Datas !== undefined) throw new TypeError();
    const listed = entries.parse(parsed.Datas ?? parsed.Result?.Datas);
    const manifest = arkAgentPlanModels(), known = new Map(manifest.map(model => [model.model_id, model]));
    const models = new Map(profile.models
      .filter(model => !retiredVectorModels.has(model.model_id))
      .map(model => [model.model_id, model]));
    for (const { ModelID } of listed) {
      if (retiredVectorModels.has(ModelID)) continue;
      const model = known.get(ModelID);
      if (model) models.set(ModelID, models.get(ModelID) ?? model);
      else if (!models.has(ModelID)) models.set(ModelID, modelDescriptorSchema.parse({ adapter: profile.adapter, provider_id: profile.provider_id, version: ARK_AGENT_PLAN_CATALOG_VERSION, model_id: ModelID, catalog_status: "pending", capabilities: [], input_modalities: [], output_modalities: [], parameter_schema: { type: "object", properties: {}, additionalProperties: false }, verified: false }));
    }
    if (models.size > 10000) throw new TypeError();
    return Object.freeze([...models.values()].sort((left, right) => left.model_id < right.model_id ? -1 : left.model_id > right.model_id ? 1 : 0).map(model => Object.freeze(modelDescriptorSchema.parse(model))));
  } catch { throw new TypeError("Agent Plan model catalog response is invalid"); }
}

export class ArkAgentPlanModelCatalogClient {
  readonly #profile: SafeProviderProfileV4;
  readonly #dependencies: LlmAdapterDependencies;
  constructor(profile: SafeProviderProfileV4, dependencies: LlmAdapterDependencies) {
    this.#profile = assertProfileMatchesTemplate(profile);
    if (this.#profile.provider_id !== "volcengine-agent-plan") throw new TypeError("Agent Plan model catalog profile is invalid");
    this.#dependencies = snapshotLlmAdapterDependencies(dependencies);
  }
  async refreshModels(signal: AbortSignal): Promise<readonly ModelDescriptor[]> {
    const profile = this.#profile, dependencies = this.#dependencies;
    const fail = (code: "CONFIG_INVALID" | "AUTHENTICATION_FAILED" | "RATE_LIMITED" | "UPSTREAM_REJECTED" | "OUTPUT_INVALID") => new ProviderOperationError(createProviderFailure({ adapter: profile.adapter, correlation_id: "correlation_00000000000000000000000000", provider_id: profile.provider_id, code, detail: "Agent Plan model catalog refresh failed", phase: code === "OUTPUT_INVALID" ? "decode" : "submit", retryable: false }));
    if (!profile.model_catalog_credential_ref) throw fail("CONFIG_INVALID");
    const edition = profile.config.model_catalog_edition ?? "personal";
    if (edition !== "personal" && edition !== "enterprise") throw fail("CONFIG_INVALID");
    const timeout = Math.min(30000, profile.limits.total_timeout_ms), deadline_at_ms = dependencies.clock.now() + timeout;
    return dependencies.concurrency.run(`${dependencies.snapshot_id}:${profile.profile_id}:model-catalog`, profile.limits.concurrency, { signal, deadline_at_ms }, async () => {
      signal.throwIfAborted();
      const response = await dependencies.http.request({ origin: "https://ark.cn-beijing.volcengineapi.com", path: "/", query: { Action: "ListArkAgentPlanModel", Version: "2024-01-01" }, method: "POST", operation: "read", redirectPolicy: "reject", proxy: profile.endpoint.proxy, headers: { accept: "application/json", "content-type": "application/json" }, json: { Edition: edition }, limits: { connect_timeout_ms: Math.min(profile.limits.connect_timeout_ms, timeout), first_byte_timeout_ms: timeout, idle_timeout_ms: timeout, total_timeout_ms: timeout }, credential: { credential_ref: profile.model_catalog_credential_ref!, placements: [{ kind: "volcengine-v4-hmac-sha256" }], purpose: { kind: "provider-model-catalog", authorization: "volcengine-access-secret", provider_id: "volcengine-agent-plan", profile_id: profile.profile_id } } }, signal);
      signal.throwIfAborted();
      if (response.status < 200 || response.status >= 300) throw fail(response.status === 401 || response.status === 403 ? "AUTHENTICATION_FAILED" : response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_REJECTED");
      try { return parseArkAgentPlanModelCatalog(response.body, profile); } catch { throw fail("OUTPUT_INVALID"); }
    });
  }
}
