import { describe, expect, it } from "vitest";

import {
  ipcContract,
  rendererProviderProfileSchema,
  utilityCommandSchema,
  utilityEventSchema,
} from "@onepix/contracts";
import { createProfileFromTemplate } from "@onepix/provider-adapters";

const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const ENVELOPE = {
  request_id: "provider_request_01j00000000000000000000000",
  schema_version: 1,
  timestamp: "2026-10-22T00:00:00.000Z",
} as const;
const REQUEST = {
  probe_authorization: { allow_unknown_cost: true, max_calls: 1 },
  model_id: "arbitrary-provider-model",
  profile_id: PROFILE_ID,
  schema_version: 1,
} as const;
const OBSERVATION = {
  execution_fingerprint: "a".repeat(64),
  feature: "json_object",
  observed_at: "2026-10-22T00:00:00.000Z",
  reason: "verified-json-object",
  schema_version: 1,
  source: "probe",
  state: "supported",
} as const;

const COMMAND = { ...ENVELOPE, ...REQUEST, type: "provider.model-capability-probe" };
const EVENT = {
  ...ENVELOPE,
  model_id: REQUEST.model_id,
  observation: OBSERVATION,
  profile_id: PROFILE_ID,
  snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  type: "provider.model-capabilities-probed",
};

describe("provider model capability probe transport", () => {
  it("accepts one- and two-call authorized Utility commands and rejects caller proof or arbitrary request data", () => {
    expect(utilityCommandSchema.safeParse(COMMAND).success).toBe(true);
    expect(utilityCommandSchema.safeParse({
      ...COMMAND, probe_authorization: { allow_unknown_cost: true, max_calls: 2 },
    }).success).toBe(true);
    for (const request of [
      { ...COMMAND, probe_authorization: undefined },
      { ...COMMAND, probe_authorization: { allow_unknown_cost: false, max_calls: 1 } },
      { ...COMMAND, probe_authorization: { allow_unknown_cost: true, max_calls: 3 } },
      { ...COMMAND, probe_authorization: { ...REQUEST.probe_authorization, extra: true } },
      { ...COMMAND, observation: OBSERVATION },
      { ...COMMAND, endpoint: { origin: "https://untrusted.example" } },
      { ...COMMAND, request: { messages: [] } },
      { ...COMMAND, profile_id: "../profile" },
      { ...COMMAND, model_id: "" },
      { ...COMMAND, schema_version: 2 },
    ]) expect(utilityCommandSchema.safeParse(request).success).toBe(false);
  });

  it("accepts the exact source-bound observation event and rejects raw or malformed evidence", () => {
    expect(utilityEventSchema.safeParse(EVENT).success).toBe(true);
    for (const event of [
      { ...EVENT, snapshot_id: "unbound" },
      { ...EVENT, observation: { ...OBSERVATION, raw_response: "secret" } },
      { ...EVENT, observation: { ...OBSERVATION, execution_fingerprint: "invalid" } },
      { ...EVENT, observation: { ...OBSERVATION, state: "maybe" } },
      { ...EVENT, credential: "secret" },
    ]) expect(utilityEventSchema.safeParse(event).success).toBe(false);
  });

  it("registers a strict IPC request with explicit paid-call authorization", () => {
    const contract = (ipcContract as Record<string, { request: { safeParse(value: unknown): { success: boolean } } }>)["provider:model-capability-probe"];
    expect(contract).toBeDefined();
    expect(contract!.request.safeParse(REQUEST).success).toBe(true);
    expect(contract!.request.safeParse({ ...REQUEST, observation: OBSERVATION }).success).toBe(false);
    expect(contract!.request.safeParse({ ...REQUEST, authorization: REQUEST.probe_authorization }).success).toBe(false);
    expect(contract!.request.safeParse({ ...REQUEST, probe_authorization: undefined }).success).toBe(false);
  });

  it("accepts a safe planning-capability projection without accepting arbitrary provider data", () => {
    const { config: _config, ...base } = createProfileFromTemplate({
      alias: "Saved", profile_id: PROFILE_ID, template_id: "openai",
    });
    const profile = {
      ...base,
      credential_configured: false,
      editable_config: {},
      editable_limits: {},
      models: base.models.map((model) => ({ ...model, planning_capability: "unknown" })),
    };
    expect(rendererProviderProfileSchema.safeParse(profile).success).toBe(true);
    expect(rendererProviderProfileSchema.safeParse({
      ...profile, models: profile.models.map((model) => ({ ...model, planning_capability: "maybe" })),
    }).success).toBe(false);
  });
});

it("allows automatic reuse of native proof without accepting caller supplied capability",()=>{
 const request=ipcContract["provider:model-capability-probe"].request;
 expect(request.safeParse({...REQUEST,reuse_verified:true}).success).toBe(true);
 expect(request.safeParse({...REQUEST,reuse_verified:true,planning_capability:"supported"}).success).toBe(false);
});
