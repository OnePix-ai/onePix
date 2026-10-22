import { describe, expect, it } from "vitest";
import { createProfileFromTemplate, createProviderConfigSnapshot, modelCapabilityFingerprint } from "@onepix/provider-adapters";
import type { ProviderConfigSnapshot } from "@onepix/model-ports";
import type { ProviderHttpRequestInput, ProviderHttpResponse, ProviderHttpTransport } from "@onepix/provider-adapters/node";
import { UtilityProviderHost } from "../src/internal/utility/provider/host.js";

function snapshot(revision: number): ProviderConfigSnapshot {
  const created = createProfileFromTemplate({ template_id: "openai", alias: "Probe", profile_id: "provider_profile_01j10000000000000000000000" });
  return createProviderConfigSnapshot({ schema_version: 6, revision, agent_defaults: {}, defaults: {}, profiles: [{ ...created, enabled: true,
    credential_ref: "credential_01j10000000000000000000000", models: [{ ...created.models[0]!, model_id: "arbitrary-model" }] }] });
}
function completion(input: ProviderHttpRequestInput): ProviderHttpResponse {
  const body = JSON.parse(new TextDecoder().decode(input.body)) as { messages: [{content: string}]; model: string };
  const nonce = /nonce ([a-f0-9]{32})/u.exec(body.messages[0].content)?.[1];
  return { body: new TextEncoder().encode(JSON.stringify({ model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ nonce, result: { ok: true, values: [1,2] } }) } }] })), headers: {}, status: 200 };
}
function harness(reply: (input: ProviderHttpRequestInput) => Promise<ProviderHttpResponse> = async (input) => completion(input), verifyCredentialSnapshot?: (snapshot: ProviderConfigSnapshot) => void) {
  const calls: ProviderHttpRequestInput[] = []; let next = 0;
  const host = new UtilityProviderHost({
    clock: { now: () => Date.now(), setTimeout: (fn, delay) => setTimeout(fn, delay), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    credentialResolver: { resolve: async () => { throw new Error("Fixture transport owns credentials"); } },
    createHttpTransport: () => ({ request: async (input: ProviderHttpRequestInput) => { calls.push(input); return reply(input); } }) as unknown as ProviderHttpTransport,
    ...(verifyCredentialSnapshot === undefined ? {} : { verifyCredentialSnapshot }),
    ids: { preparedProviderRegistryId: () => `provider_prepared_01j${String(next++).padStart(23, "0")}` },
  });
  return { host, calls };
}
async function activate(host: UtilityProviderHost, config: ProviderConfigSnapshot): Promise<void> { const prepared = await host.prepareSnapshot(config); await host.activatePrepared(prepared.prepared_id); }

describe("Utility native capability probe ownership", () => {
  it("makes no call on activation and returns exact source IDs/snapshot for an explicit selected model", async () => {
    const { host, calls } = harness(); const config = snapshot(1); await activate(host, config);
    expect(calls).toHaveLength(0);
    const profile = config.profiles[0]!; const model = profile.models[0]!;
    const result = await host.probeModelCapabilities(profile.profile_id, model.model_id, new AbortController().signal);
    expect(result).toMatchObject({ schema_version: 1, snapshot_id: config.snapshot_id, profile_id: profile.profile_id, model_id: model.model_id,
      observation: { state: "supported", feature: "json_object", execution_fingerprint: modelCapabilityFingerprint(profile, model) } });
    expect(calls).toHaveLength(1); expect(host.currentSnapshotId()).toBe(config.snapshot_id); expect(model.capability_observations).toBeUndefined(); host.dispose();
  });
  it("rejects unknown IDs before submission", async () => {
    const { host, calls } = harness(); const config = snapshot(1); await activate(host, config);
    await expect(host.probeModelCapabilities(config.profiles[0]!.profile_id, "unconfigured", new AbortController().signal)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(calls).toHaveLength(0); host.dispose();
  });
  it("rejects an obsolete result when a newer registry becomes active", async () => {
    let finish: (() => void) | undefined;
    const { host } = harness(async (input) => new Promise((resolve) => { finish = () => resolve(completion(input)); }));
    const config = snapshot(1); await activate(host, config);
    const pending = host.probeModelCapabilities(config.profiles[0]!.profile_id, "arbitrary-model", new AbortController().signal);
    await activate(host, snapshot(2)); finish?.();
    await expect(pending).rejects.toMatchObject({ code: "CONFIG_INVALID" }); host.dispose();
  });
  it("checks the credential snapshot before native submission", async () => {
    const { host, calls } = harness(undefined, () => { throw new Error("Revoked credential binding"); }); const config = snapshot(1); await activate(host, config);
    await expect(host.probeModelCapabilities(config.profiles[0]!.profile_id, "arbitrary-model", new AbortController().signal)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(calls).toHaveLength(0); host.dispose();
  });
});
