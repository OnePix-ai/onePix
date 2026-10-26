import { provenEvaluationProfile } from "./evaluation-model-capability-fixture.js";
import { describe, expect, it } from "vitest";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { type ProviderConfigSnapshot, type ProviderRegistryLease, type TextGenerationRequest } from "@onepix/model-ports";
import { taskIdSchema } from "@onepix/domain";
import { createAgentRuntimeFactory, creationModelIdentitySchema, type SkillEvaluationModelIdentityV1 } from "../../src/utility/agent/runtime-factory.js";

const task = taskIdSchema.parse(`task_${"a".repeat(26)}`);
const selected = (model_id = "model-b") => ({ model_id, profile_id: `provider_profile_${"a".repeat(26)}`, provider_id: "openai-compatible" });
function snapshot(planning: string | null = "model-b", revision = 1): ProviderConfigSnapshot {
  const adapter = { id: "openai-compatible", version: "1.0.0" };
  return createProviderConfigSnapshot({ schema_version: 6, revision, defaults: {}, agent_defaults: planning ? { planning: selected(planning) } : {}, profiles: [provenEvaluationProfile({
    adapter, alias: "Evaluation", config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`,
    display_name: "Evaluation", enabled: true, endpoint: { kind: "https", origin: "https://api.example", proxy: null },
    limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 },
    models: ["model-b", "model-a"].map(model_id => ({ adapter, capabilities: ["text"], input_modalities: ["text"], output_modalities: ["text", "json"], model_id, provider_id: "openai-compatible", verified: true, version: "1.0.0", parameter_schema: {} })),
    profile_id: selected().profile_id, provider_id: selected().provider_id, result_origins: ["https://api.example"], template_id: "openai-compatible", template_version: 1,
  })] });
}
function fixture(planning: string | undefined = "model-b") {
  const configuration={schema_version:1 as const,id:"original.image",version:"1",dimensions:{kind:"range" as const,multiple:16,min_edge:16,max_edge:3840,min_pixels:655360,max_pixels:8294400,max_aspect_ratio:3}};
  const state = { configuration, current: snapshot(planning ?? null), retains: 0, releases: 0, generates: 0, resolved: [] as unknown[], restored: [] as unknown[], resolveFailure: false, noText: false, wrongSnapshot: false, restoreFailure: false };
  const leases: ProviderRegistryLease[] = [];
  const unused = (): never => { throw Error("Unrelated provider capability"); };
  function lease(raw: ProviderConfigSnapshot): ProviderRegistryLease {
    const value = structuredClone(state.wrongSnapshot ? state.current : raw);
    const result: ProviderRegistryLease = {
      snapshot: value, snapshot_id: value.snapshot_id, defaults: value.defaults, workflow_catalog: [],
      catalog: value.profiles.flatMap(profile => profile.models.map(model => ({ alias: profile.alias, profile_id: profile.profile_id, model: state.noText ? { ...model, capabilities: ["image"] } : model }))),
      release: () => { state.releases++; }, retain: unused,
      resolveText: selection => { state.resolved.push(selection); if (state.resolveFailure) throw Error("Port unavailable"); return { generate: async () => { state.generates++; return { response_format: "text", response: "Controlled transport response", adapter: { id: "openai-compatible", version: "1.0.0" }, diagnostics: [] }; } }; },
      imageConfiguration:selection=>{if(selection.profile_id!==selected().profile_id||selection.provider_id!==selected().provider_id)throw Error("foreign_selection");return state.configuration;},
      resolveTranscription: unused, resolveVision: unused, resolveImage: unused, videoInputRoles: unused, resolveVideo: unused, resolveSpeech: unused, resolveWorkflow: unused,
    };
    leases.push(result); return result;
  }
  const providerHost = {
    retainAgentCurrent: () => { state.retains++; return lease(state.current); },
    restore: async (value: ProviderConfigSnapshot, originalTask: string | undefined, scope: "agent-interactive") => {
      state.restored.push({ snapshot: structuredClone(value), task_id: originalTask, scope });
      if (state.restoreFailure) throw Error("Original snapshot unavailable"); return lease(value);
    },
  };
  const factory = createAgentRuntimeFactory({ executionMode: "development", providerHost });
  return { state, leases, providerHost, factory };
}
const request = (identity: SkillEvaluationModelIdentityV1): TextGenerationRequest => ({ task_id: identity.task_id, selection: identity.selection, prompt: "Evaluate the owned bounded sample", max_output_tokens: 32, temperature: 0, response_format: "text", correlation_id: `correlation_${"c".repeat(26)}` });

describe("retained Skill evaluation model", () => {
  it.each(["explicit", "default", "automatic", "automatic-no-default"])("reuses %s planning selection without dispatch and freezes the original identity", async mode => {
    const f = fixture(mode === "automatic-no-default" ? undefined : "model-b");
    if (mode === "automatic-no-default") f.state.current = snapshot(null);
    const overrides = mode === "explicit" ? { schema_version: 1 as const, planning: selected("model-a") } : mode === "automatic" ? { schema_version: 2 as const, planning: null } : undefined;
    const original = structuredClone(f.state.current);
    const acquired = await f.factory.beginSkillEvaluation(task, overrides); expect(acquired).toBeDefined();
    expect(acquired!.identity.selection).toEqual(selected(mode === "default" ? "model-b" : "model-a"));
    expect(acquired!.identity).toMatchObject({ task_id: task, provider_snapshot: original, snapshot_id: original.snapshot_id });
    expect(f.state).toMatchObject({ retains: 1, releases: 0, generates: 0, resolved: [acquired!.identity.selection] });
    expect(Object.isFrozen(acquired!.identity.provider_snapshot.profiles[0]!.models)).toBe(true);
    (f.leases[0]!.snapshot as unknown as { profiles: Array<{ alias: string }> }).profiles[0]!.alias = "Mutated lease value";
    expect(acquired!.identity.provider_snapshot).toEqual(original);
    const persisted = JSON.parse(JSON.stringify(acquired!.identity)); persisted.selection.model_id = "caller mutation";
    expect(acquired!.identity.selection.model_id).not.toBe(persisted.selection.model_id);
    acquired!.release(); acquired!.release(); expect(f.state.releases).toBe(1);
    await expect(acquired!.text_generation.generate(request(acquired!.identity), new AbortController().signal)).rejects.toThrow(/released/);
    expect(f.state.generates).toBe(0);
  });
  it("restores the exact original snapshot and model under the original task after current defaults change", async () => {
    const f = fixture(), first = (await f.factory.beginSkillEvaluation(task))!, identity = JSON.parse(JSON.stringify(first.identity)); first.release();
    f.state.current = snapshot("model-a", 2);
    const original = structuredClone(identity), pending = f.factory.restoreSkillEvaluation(identity);
    identity.selection.model_id = "mutated"; identity.provider_snapshot.profiles[0].alias = "mutated";
    const restored = await pending;
    expect(restored.identity).toEqual(original);
    expect(f.state.restored).toEqual([{ snapshot: original.provider_snapshot, task_id: task, scope: "agent-interactive" }]);
    expect(f.state).toMatchObject({ retains: 1, releases: 1, generates: 0, resolved: [selected(), selected()] });
    expect(restored.identity.selection).toEqual(selected());
    await expect(restored.text_generation.generate({ ...request(restored.identity), task_id: `task_${"d".repeat(26)}` }, new AbortController().signal)).rejects.toThrow(/identity/);
    await expect(restored.text_generation.generate({ ...request(restored.identity), selection: selected("model-a") }, new AbortController().signal)).rejects.toThrow(/identity/);
    expect(f.state.generates).toBe(0);
    expect(await restored.text_generation.generate(request(restored.identity), new AbortController().signal)).toMatchObject({ response: "Controlled transport response" });
    restored.release(); restored.release(); expect(f.state).toMatchObject({ releases: 2, generates: 1 });
  });
  it.each(["model", "snapshot", "snapshot-id", "digest", "task"])("rejects tampered %s before restoring or resolving a lease", async change => {
    const f = fixture(), first = (await f.factory.beginSkillEvaluation(task))!; first.release(); const identity = JSON.parse(JSON.stringify(first.identity));
    if (change === "model") identity.selection.model_id = "model-a";
    if (change === "snapshot") identity.provider_snapshot.profiles[0].alias = "Changed";
    if (change === "snapshot-id") identity.snapshot_id = snapshot("model-a", 2).snapshot_id;
    if (change === "digest") identity.model_digest = "f".repeat(64);
    if (change === "task") identity.task_id = "";
    await expect(f.factory.restoreSkillEvaluation(identity)).rejects.toThrow();
    expect(f.state).toMatchObject({ retains: 1, releases: 1, restored: [], generates: 0 });
  });
  it.each(["no-text", "wrong-snapshot", "resolve-failure", "restore-failure"])("cleans up original restore %s without choosing a current replacement", async fault => {
    const f = fixture(), first = (await f.factory.beginSkillEvaluation(task))!; first.release();
    f.state.current = snapshot("model-a", 2);
    f.state.noText = fault === "no-text"; f.state.wrongSnapshot = fault === "wrong-snapshot"; f.state.resolveFailure = fault === "resolve-failure"; f.state.restoreFailure = fault === "restore-failure";
    await expect(f.factory.restoreSkillEvaluation(first.identity)).rejects.toThrow();
    expect(f.state).toMatchObject({ retains: 1, releases: fault === "restore-failure" ? 1 : 2, generates: 0 });
  });
  it("releases an absent selection and resolution error once", async () => {
    const f = fixture();
    expect(await f.factory.beginSkillEvaluation(task, { schema_version: 1, planning: selected("missing") })).toBeUndefined();
    expect(f.state.releases).toBe(1); f.state.noText = true;
    expect(await f.factory.beginSkillEvaluation(task)).toBeUndefined();
    expect(f.state.releases).toBe(2); f.state.noText = false; f.state.resolveFailure = true;
    await expect(f.factory.beginSkillEvaluation(task)).rejects.toThrow("Port unavailable");
    expect(f.state).toMatchObject({ retains: 3, releases: 3, generates: 0 });
  });
  it("does not substitute current providers or fixture availability for unavailable restore", async () => {
    const f = fixture(), first = (await f.factory.beginSkillEvaluation(task))!; first.release();
    const absent = createAgentRuntimeFactory({ executionMode: "development", providerHost: { retainAgentCurrent: f.providerHost.retainAgentCurrent } });
    await expect(absent.restoreSkillEvaluation(first.identity)).rejects.toThrow(/restore_unavailable/);
    const fixtureOnly = createAgentRuntimeFactory({ executionMode: "development", useFixture: true, fixtureRuntime: { plan: async () => ({ status: "disabled", reason: "agent_disabled" }) }, providerHost: f.providerHost });
    expect(await fixtureOnly.beginSkillEvaluation(task)).toBeUndefined();
    await expect(fixtureOnly.restoreSkillEvaluation(first.identity)).rejects.toThrow(/restore_unavailable/);
    expect(f.state).toMatchObject({ retains: 1, releases: 1, restored: [], generates: 0 });
  });
});


describe("original creator model lease", () => {
  it("binds execution defaults to the original task policy and exposes only retained speech choices", async () => {
    const f=fixture();const {snapshot_id:_id,...body}=f.state.current;
    f.state.current=createProviderConfigSnapshot({...body,defaults:{video:selected("model-a")},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["text","speech","video"]}))}))});
    const voices={voice_ids:["saved-voice"],custom_voice_id_allowed:false,speed:{min:0.5,max:2},reference_audio:false};
    const acquire=f.providerHost.retainAgentCurrent;
    f.providerHost.retainAgentCurrent=()=>({...acquire(),speechConfiguration:()=>voices});
    const original={schema_version:2 as const,execution:{video:selected("model-b")}};
    const creator=(await f.factory.beginCreation(original))!;
    const inputs=creator.executionInputs(original);
    expect(inputs.capability_defaults.video).toEqual(selected("model-b"));
    expect(inputs.resolved_model_policy?.execution.video).toEqual(selected("model-b"));
    expect(inputs.capability_catalog.find(row=>row.model_id==="model-b")?.speech_configuration).toEqual(voices);
    expect(f.state.generates).toBe(0);
    const retained=structuredClone(inputs);voices.voice_ids[0]="changed-current-voice";
    expect(creator.executionInputs(original)).toEqual(retained);
    expect(()=>creator.executionInputs({schema_version:2,execution:{video:selected("not-registered")}})).toThrow("creation_execution_policy_unavailable");
    creator.release();
  });

  it("projects execution inputs from the same original creator lease without invoking or retaining providers", async () => {
    const f=fixture();const {snapshot_id:_id,...body}=f.state.current;f.state.current=createProviderConfigSnapshot({...body,defaults:{text:selected("model-a")},profiles:body.profiles.map(profile=>({...profile,models:profile.models.map(model=>({...model,capabilities:["text","image"]}))}))});
    const creator=(await f.factory.beginCreation())!,original=structuredClone(f.state.current);
    const inputs=creator.executionInputs();
    expect(inputs.provider_snapshot).toEqual({id:original.snapshot_id,digest:original.snapshot_id.slice("provider_snapshot_".length)});
    expect(inputs.capability_catalog.map(row=>row.model_id)).toEqual(["model-a","model-b"]);
    expect(inputs.capability_defaults).toEqual({text:selected("model-a")});
    expect(inputs.capability_catalog.every(row=>JSON.stringify(row.image_configuration)===JSON.stringify(f.state.configuration))).toBe(true);
    expect(JSON.stringify(inputs)).not.toMatch(/credential|endpoint|api.example/);
    expect(Object.isFrozen(inputs.capability_catalog)).toBe(true);
    f.state.current=snapshot("model-a",2);
    expect(creator.executionInputs()).toEqual(inputs);
    expect(f.state).toMatchObject({retains:1,generates:0,resolved:[selected()]});
    creator.release();expect(()=>creator.executionInputs()).toThrow(/released/);
    const restored=await f.factory.restoreCreation(creator.identity);
    expect(restored.executionInputs()).toEqual(inputs);
    expect(f.state.retains).toBe(1);restored.release();
  });

  it("captures the same selected lease and derives auxiliary identity without choosing current defaults", async () => {
    const f = fixture(), original = structuredClone(f.state.current);
    const creator = (await f.factory.beginCreation())!;
    expect(creator.identity).toBeDefined();
    expect(creator.identity).toMatchObject({ selection: selected(), provider_snapshot: original, snapshot_id: original.snapshot_id });
    expect(creator.identity).not.toHaveProperty("task_id");
    expect(Object.isFrozen(creator.identity.provider_snapshot.profiles[0]!.models)).toBe(true);
    f.state.current = snapshot("model-a", 2);
    (f.leases[0]!.snapshot as unknown as { profiles: Array<{ alias: string }> }).profiles[0]!.alias = "Changed raw lease";
    const identity = creator.evaluationIdentity(task);
    expect(identity).toEqual({ ...creator.identity, task_id: task });
    expect(identity.provider_snapshot).toEqual(original);
    expect(creator.evaluationIdentity(`task_${"d".repeat(26)}`)).toEqual({ ...creator.identity, task_id: `task_${"d".repeat(26)}` });
    expect(f.state).toMatchObject({ retains: 1, releases: 0, generates: 0, restored: [], resolved: [selected()] });
    creator.release(); creator.release(); expect(f.state.releases).toBe(1);
  });
  it("restores the pinned creator without a task ID or a current-default lease and detaches input", async () => {
    const f = fixture(), first = (await f.factory.beginCreation())!;
    expect(first.identity).toBeDefined();
    const identity = JSON.parse(JSON.stringify(first.identity)), original = structuredClone(identity); first.release();
    f.state.current = snapshot("model-a", 2);
    const pending = f.factory.restoreCreation(identity);
    identity.selection.model_id = "mutated"; identity.provider_snapshot.profiles[0].alias = "mutated";
    const restored = await pending;
    expect(restored.identity).toEqual(original);
    expect(restored.evaluationIdentity(task)).toEqual({ ...original, task_id: task });
    expect(f.state.restored).toEqual([{ snapshot: original.provider_snapshot, task_id: undefined, scope: "agent-interactive" }]);
    expect(f.state).toMatchObject({ retains: 1, releases: 1, generates: 0, resolved: [selected(), selected()] });
    restored.release(); restored.release(); expect(f.state.releases).toBe(2);
  });
  it.each(["model", "snapshot", "snapshot-id", "digest", "task"])("rejects changed creator %s before provider restore", async change => {
    const f = fixture(), first = (await f.factory.beginCreation())!;
    expect(first.identity).toBeDefined();
    const identity = JSON.parse(JSON.stringify(first.identity)); first.release();
    if (change === "model") identity.selection.model_id = "model-a";
    if (change === "snapshot") identity.provider_snapshot.profiles[0].alias = "Changed";
    if (change === "snapshot-id") identity.snapshot_id = snapshot("model-a", 2).snapshot_id;
    if (change === "digest") identity.model_digest = "f".repeat(64);
    if (change === "task") identity.task_id = task;
    expect(creationModelIdentitySchema.safeParse(identity).success).toBe(false);
    await expect(f.factory.restoreCreation(identity)).rejects.toThrow();
    expect(f.state).toMatchObject({ retains: 1, releases: 1, restored: [], generates: 0 });
  });
  it.each(["no-text", "wrong-snapshot", "resolve-failure", "restore-failure"])("cleans up creator restore %s without retaining a replacement", async fault => {
    const f = fixture(), first = (await f.factory.beginCreation())!; first.release();
    f.state.current = snapshot("model-a", 2);
    f.state.noText = fault === "no-text"; f.state.wrongSnapshot = fault === "wrong-snapshot"; f.state.resolveFailure = fault === "resolve-failure"; f.state.restoreFailure = fault === "restore-failure";
    await expect(f.factory.restoreCreation(first.identity)).rejects.toThrow();
    expect(f.state).toMatchObject({ retains: 1, releases: fault === "restore-failure" ? 1 : 2, generates: 0 });
  });
  it("keeps explicit creator selection and releases failures once", async () => {
    const f = fixture();
    const explicit = (await f.factory.beginCreation({ schema_version: 1, planning: selected("model-a") }))!;
    expect(explicit.identity.selection).toEqual(selected("model-a")); explicit.release();
    expect(await f.factory.beginCreation({ schema_version: 1, planning: selected("missing") })).toBeUndefined();
    f.state.noText = true; expect(await f.factory.beginCreation()).toBeUndefined();
    f.state.noText = false; f.state.resolveFailure = true;
    await expect(f.factory.beginCreation()).rejects.toThrow("Port unavailable");
    expect(f.state).toMatchObject({ retains: 4, releases: 4, generates: 0 });
  });
  it("refuses missing restore support without choosing a current model", async () => {
    const f = fixture(), first = (await f.factory.beginCreation())!; first.release();
    const absent = createAgentRuntimeFactory({ executionMode: "development", providerHost: { retainAgentCurrent: f.providerHost.retainAgentCurrent } });
    await expect(absent.restoreCreation(first.identity)).rejects.toThrow(/restore_unavailable/);
    expect(f.state).toMatchObject({ retains: 1, releases: 1, generates: 0, restored: [] });
  });
});
