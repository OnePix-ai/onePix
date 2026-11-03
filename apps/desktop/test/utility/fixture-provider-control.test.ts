import { expect, it, vi } from "vitest";
import { providerModelCapabilityProbeResultV1Schema, type ProviderUtilityControl } from "@onepix/contracts";
import { textExecutionConfigV1Schema } from "@onepix/model-ports";
import { fixtureProviderControl } from "../../../../packages/node-engine/src/internal/utility/assembly.js";

const unexpected = (): never => { throw Error("Unrelated provider operation"); };
function hostWith(probe?: ProviderUtilityControl["probeModelCapabilities"]): ProviderUtilityControl {
  return {
    activatePrepared: unexpected, applyStartupSnapshot: unexpected, discardPrepared: unexpected,
    listActionTransferCapabilities: unexpected, listConnectionCapabilities: unexpected,
    listImageToVideoCapabilities: unexpected, listWorkflowCatalog: unexpected,
    listVoices: unexpected, prepareSnapshot: unexpected, refreshModels: unexpected,
    refreshVoices: unexpected, prepareWorkflowRefresh: unexpected, testConnection: unexpected,
    ...(probe === undefined ? {} : { probeModelCapabilities: probe }),
  };
}

const result = providerModelCapabilityProbeResultV1Schema.parse({
  schema_version: 1, profile_id: "provider_profile_01j00000000000000000000000", model_id: "entry-model",
  snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
  observation: { schema_version: 1, source: "probe", feature: "json_object", state: "unknown", reason: "request-failed",
    observed_at: "2026-11-02T00:00:00.000Z", execution_fingerprint: "b".repeat(64) },
});

it("keeps real capability probing through the fixture decorator with exact owner and arguments", async () => {
  const probe = vi.fn(async function(this: ProviderUtilityControl) { expect(this).toBe(host); return result; });
  const host = hostWith(probe), control = fixtureProviderControl(host), signal = new AbortController().signal;
  const config = textExecutionConfigV1Schema.parse({ schema_version: 1, protocol: "chat-completions", response_format: "json", max_output_tokens: 256 });
  expect(control.probeModelCapabilities).toBeTypeOf("function");
  expect(await control.probeModelCapabilities!(result.profile_id, result.model_id, signal, config)).toBe(result);
  expect(probe).toHaveBeenCalledExactlyOnceWith(result.profile_id, result.model_id, signal, config);
});

it("keeps original capability probe failures and never fabricates supported evidence", async () => {
  const failure = Error("Original probe failure"), probe = vi.fn(async () => { throw failure; });
  const control = fixtureProviderControl(hostWith(probe)), signal = new AbortController().signal;
  await expect(control.probeModelCapabilities!(result.profile_id, result.model_id, signal)).rejects.toBe(failure);
  expect(probe).toHaveBeenCalledExactlyOnceWith(result.profile_id, result.model_id, signal);
});

it("leaves capability probing absent when the actual host has no probe support", () => {
  expect(fixtureProviderControl(hostWith())).not.toHaveProperty("probeModelCapabilities");
});
