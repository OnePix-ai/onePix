import { ProviderOperationError, type ModelDescriptor, type SafeProviderProfileV4 } from "@onepix/model-ports";
import { canonicalProviderJson } from "../core/canonical-json.js";
import { createProviderFailure } from "../core/failure.js";
import type { ProviderAdapterContext, ProviderAdapterRegistration } from "../core/registry.js";
import type { DirectMediaModelBinding } from "../direct-media/model-binding.js";
import { WaveSpeedAvatarAdapter, type WaveSpeedAvatarAdapterDependencies } from "./adapter.js";
import { assertWaveSpeedProfile, createWaveSpeedBindings } from "./catalog.js";
import {waveSpeedProductionCapability} from "./production-capability.js";
import { waveSpeedBalanceResponseSchema, parseWaveSpeedProviderJson } from "./schemas.js";
export type WaveSpeedRegistrationDependencies = Omit<WaveSpeedAvatarAdapterDependencies, "concurrency">;
export function createWaveSpeedRegistration(value: SafeProviderProfileV4, supplied: readonly DirectMediaModelBinding[], dependencyValues: WaveSpeedRegistrationDependencies): ProviderAdapterRegistration {
  const profile = assertWaveSpeedProfile(value),
    bindings = createWaveSpeedBindings(profile),
    deps = Object.freeze({
      ...dependencyValues
    });
  if (bindings.length !== supplied.length || bindings.some((binding, i) => binding.parameters !== supplied[i]?.parameters || binding.profile_id !== supplied[i]?.profile_id || canonicalProviderJson(binding.protocol) !== canonicalProviderJson(supplied[i]?.protocol))) throw invalid();
  const fail = (code: "OUTPUT_INVALID" | "AUTHENTICATION_FAILED" | "PERMISSION_DENIED" | "RATE_LIMITED" | "UPSTREAM_UNAVAILABLE" | "UPSTREAM_REJECTED") => new ProviderOperationError(createProviderFailure({
    adapter: profile.adapter,
    correlation_id: "correlation_00000000000000000000000000",
    provider_id: profile.provider_id,
    code,
    phase: "connect",
    retryable: false,
    detail: "WaveSpeed authentication check failed"
  }));
  const probe = async (signal: AbortSignal) => {
    if (!profile.enabled || !profile.credential_ref) throw invalid();
    const remaining = Math.min(30_000, profile.limits.total_timeout_ms),
      deadline = deps.clock.now() + remaining;
    let response;
    try {
      response = await deps.media.request({
        credential: {
          credential_ref: profile.credential_ref,
          placements: [{
            kind: "bearer"
          }],
          purpose: {
            authorization: "bearer",
            kind: "provider-http",
            profile_id: profile.profile_id,
            provider_id: "wavespeed"
          }
        },
        deadline_at_ms: deadline,
        headers: {
          accept: "application/json"
        },
        limits: {
          connect_timeout_ms: Math.min(profile.limits.connect_timeout_ms, remaining),
          first_byte_timeout_ms: Math.min(profile.limits.first_byte_timeout_ms, remaining),
          idle_timeout_ms: Math.min(profile.limits.idle_timeout_ms, remaining),
          total_timeout_ms: remaining
        },
        method: "GET",
        operation: "read",
        origin: profile.endpoint.origin,
        path: "/api/v3/balance",
        proxy: profile.endpoint.proxy,
        redirectPolicy: "reject"
      }, signal);
    } catch {
      throw fail("UPSTREAM_UNAVAILABLE");
    }
    if (response.status < 200 || response.status >= 300) throw fail(response.status === 401 ? "AUTHENTICATION_FAILED" : response.status === 403 ? "PERMISSION_DENIED" : response.status === 429 ? "RATE_LIMITED" : response.status >= 500 ? "UPSTREAM_UNAVAILABLE" : "UPSTREAM_REJECTED");
    try {
      waveSpeedBalanceResponseSchema.parse(parseWaveSpeedProviderJson(response.body));
    } catch {
      throw fail("OUTPUT_INVALID");
    }
  };
  return Object.freeze({
    connection: profile.enabled ? Object.freeze({
      mode: "remote-safe" as const,
      probe
    }) : Object.freeze({
      mode: "local-validation" as const
    }),
    descriptor: Object.freeze({
      adapter: profile.adapter,
      capabilities: Object.freeze(["video"] as const),
      config_schema_version: 1 as const,
      display_name: profile.display_name,
      provider_id: profile.provider_id,
      transport_kinds: Object.freeze(["https"] as const)
    }),
    directMediaBindings: bindings,
    production_capabilities:Object.fromEntries(profile.models.flatMap(model=>{const descriptor=waveSpeedProductionCapability(model);return descriptor?[[model.model_id,descriptor]]:[];})),
    models: profile.models,
    profile_id: profile.profile_id,
    createVideo(model: ModelDescriptor, context: ProviderAdapterContext) {
      if (!profile.enabled || canonicalProviderJson(context.profile) !== canonicalProviderJson(profile) || context.snapshot_id !== deps.snapshot.snapshot_id) throw invalid();
      const binding = bindings.find(entry => entry.protocol.model_id === model.model_id);
      if (!binding) throw invalid();
      return new WaveSpeedAvatarAdapter(profile, model, binding, {
        ...deps,
        concurrency: context.concurrency
      });
    },
    dispose() {}
  });
}
function invalid() {
  return new TypeError("WaveSpeed registration configuration is invalid");
}
