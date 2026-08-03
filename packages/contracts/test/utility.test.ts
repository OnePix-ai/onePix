import {
  preparedProviderRegistryIdSchema,
  utilityCommandSchema,
  utilityEventSchema,
  type ProviderActivationResult,
  type ProviderConnectionCapabilitySummary,
  type ProviderConnectionTestResult,
  type PreparedProviderRegistry,
} from "@onepix/contracts";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters";
import { describe, expect, expectTypeOf, it } from "vitest";

const SNAPSHOT = createProviderConfigSnapshot({
  defaults: {},
  profiles: [],
  revision: 1,
  schema_version: 3,
});
const ENVELOPE = {
  request_id: "provider_request_01j00000000000000000000000",
  schema_version: 1 as const,
  timestamp: "2026-07-29T00:00:00.000Z",
};
const PREPARED_ID = "provider_prepared_01j00000000000000000000000";
const PROFILE_ID = "provider_profile_01j00000000000000000000000";
const WORKFLOW_AVAILABILITY = {
  mapping_required: 2,
  ready: 18,
  total: 21,
  unsupported_output: 1,
} as const;

describe("provider Utility contracts", () => {
  it("accepts only the exact bounded prepared Registry ID", () => {
    expect(preparedProviderRegistryIdSchema.parse(PREPARED_ID)).toBe(PREPARED_ID);
    for (const value of [
      "provider_prepared_01J00000000000000000000000",
      "provider_prepared_short",
      `${PREPARED_ID}0`,
      "prepared_01j00000000000000000000000",
    ]) {
      expect(preparedProviderRegistryIdSchema.safeParse(value).success).toBe(false);
    }
  });

  it.each([
    { ...ENVELOPE, snapshot: SNAPSHOT, type: "provider.prepare" },
    { ...ENVELOPE, prepared_id: PREPARED_ID, type: "provider.activate" },
    { ...ENVELOPE, prepared_id: PREPARED_ID, type: "provider.discard" },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      type: "provider.test",
    },
    {
      ...ENVELOPE,
      type: "provider.connection-capabilities",
    },
    {
      ...ENVELOPE,
      type: "provider.action-transfer-catalog",
    },
    {
      ...ENVELOPE,
      type: "provider.i2v-catalog",
    },
    {
      ...ENVELOPE,
      profile_id: PROFILE_ID,
      snapshot: SNAPSHOT,
      type: "provider.workflow-refresh",
    },
  ])("accepts the safe command $type", (command) => {
    expect(utilityCommandSchema.parse(command)).toEqual(command);
  });

  it.each([
    {
      ...ENVELOPE,
      prepared_id: PREPARED_ID,
      snapshot_id: SNAPSHOT.snapshot_id,
      type: "provider.prepared",
    },
    { ...ENVELOPE, snapshot_id: SNAPSHOT.snapshot_id, type: "provider.activated" },
    { ...ENVELOPE, prepared_id: PREPARED_ID, type: "provider.discarded" },
    {
      ...ENVELOPE,
      mode: "local-validation",
      model_id: "fixture-text-model",
      provider_id: "fixture-provider",
      type: "provider.tested",
    },
    {
      ...ENVELOPE,
      capabilities: [{ mode: "remote-safe", profile_id: PROFILE_ID }],
      type: "provider.connection-capabilities-listed",
    },
    {
      ...ENVELOPE,
      capabilities: [{
        display_name: "wan2.7-videoedit (DashScope)",
        selection: { model_id: "wan2.7-videoedit", provider_id: "dashscope" },
        source: "direct",
      }],
      type: "provider.action-transfer-cataloged",
    },
    {
      ...ENVELOPE,
      capabilities: [{
        display_name: "wan2.7-i2v (DashScope)",
        selection: { model_id: "wan2.7-i2v", provider_id: "dashscope" },
        source: "direct",
      }],
      type: "provider.i2v-cataloged",
    },
    {
      ...ENVELOPE,
      prepared_id: PREPARED_ID,
      profile_id: PROFILE_ID,
      snapshot_id: SNAPSHOT.snapshot_id,
      type: "provider.workflow-refreshed",
      workflow_availability: WORKFLOW_AVAILABILITY,
    },
    {
      ...ENVELOPE,
      error: { code: "CONFIG_INVALID", message: "Provider operation failed" },
      type: "provider.failed",
    },
  ])("accepts the safe event $type", (event) => {
    expect(utilityEventSchema.parse(event)).toEqual(event);
  });

  it("rejects credential, prompt, body, endpoint, and unknown fields", () => {
    const values = [
      { ...ENVELOPE, credential: "forbidden", snapshot: SNAPSHOT, type: "provider.prepare" },
      { ...ENVELOPE, prepared_id: PREPARED_ID, prompt: "forbidden", type: "provider.activate" },
      { ...ENVELOPE, prepared_id: PREPARED_ID, response_body: {}, type: "provider.discarded" },
      {
        ...ENVELOPE,
        endpoint: "https://provider.example/v1/models",
        model_id: "fixture-text-model",
        provider_id: "fixture-provider",
        type: "provider.tested",
      },
      {
        ...ENVELOPE,
        credential: "forbidden",
        profile_id: PROFILE_ID,
        snapshot: SNAPSHOT,
        type: "provider.workflow-refresh",
      },
      {
        ...ENVELOPE,
        prepared_id: PREPARED_ID,
        profile_id: PROFILE_ID,
        remote_workflow_ref: "forbidden",
        snapshot_id: SNAPSHOT.snapshot_id,
        type: "provider.workflow-refreshed",
        workflow_availability: WORKFLOW_AVAILABILITY,
      },
      {
        ...ENVELOPE,
        prepared_id: PREPARED_ID,
        profile_id: PROFILE_ID,
        snapshot_id: SNAPSHOT.snapshot_id,
        type: "provider.workflow-refreshed",
        workflow_availability: {
          ...WORKFLOW_AVAILABILITY,
          total: WORKFLOW_AVAILABILITY.total + 1,
        },
      },
    ];
    expect(utilityCommandSchema.safeParse(values[0]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[1]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[2]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[3]).success).toBe(false);
    expect(utilityCommandSchema.safeParse(values[4]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[5]).success).toBe(false);
    expect(utilityEventSchema.safeParse(values[6]).success).toBe(false);
  });

  it("exports the promised result shapes", () => {
    expectTypeOf<PreparedProviderRegistry>().toEqualTypeOf<{
      readonly prepared_id: string;
      readonly snapshot_id: typeof SNAPSHOT.snapshot_id;
    }>();
    expectTypeOf<ProviderActivationResult>().toEqualTypeOf<{
      readonly snapshot_id: typeof SNAPSHOT.snapshot_id;
    }>();
    expectTypeOf<ProviderConnectionTestResult>().toEqualTypeOf<{
      readonly mode: "local-validation" | "remote-safe";
      readonly model_id: string;
      readonly provider_id: string;
    }>();
    expectTypeOf<ProviderConnectionCapabilitySummary>().toEqualTypeOf<{
      readonly mode: "local-validation" | "remote-safe";
      readonly profile_id: string;
    }>();
  });

  it("rejects unsafe connection capability metadata", () => {
    for (const capability of [
      { mode: "generation", profile_id: PROFILE_ID },
      { endpoint: "https://provider.example", mode: "remote-safe", profile_id: PROFILE_ID },
      { credential_ref: "credential_01j00000000000000000000000", mode: "local-validation", profile_id: PROFILE_ID },
    ]) {
      expect(utilityEventSchema.safeParse({
        ...ENVELOPE,
        capabilities: [capability],
        type: "provider.connection-capabilities-listed",
      }).success).toBe(false);
    }
  });
});
