import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parseCreationTurn } from "@onepix/agent-contracts";
import { CreationDecisionOutputFailure } from "@onepix/agent-contracts/creation-output-failure";
import { FileTaskSessionStore } from "@onepix/persistence";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
import { creationFixture } from "../../../../packages/domain/test/creation-fixture.js";
import { loadCurrentScriptToVideoSkill } from "../../../../tests/support/current-planning-skill.js";
import { openAiImageConfigurationFor } from "../../../../packages/provider-adapters/src/openai-image/configuration.js";
import { openAiImageProductionCapabilityFor } from "../../../../packages/provider-adapters/src/openai-image/production-capability.js";
import { createProviderConfigSnapshot } from "@onepix/provider-adapters/snapshot";
import { createProfileFromTemplate, modelCapabilityFingerprint, parseTokenPlanOpenAiModelCatalog } from "@onepix/provider-adapters";
import type { ModelDescriptor, ProviderConfigSnapshot, ProviderRegistryLease, TextGenerationPort } from "@onepix/model-ports";
import { createAgentRuntimeFactory, creationModelIdentitySchema } from "../../src/utility/agent/runtime-factory.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { DesktopCreationRunnerFactory } from "../../src/utility/task-session/creation-runner-factory.js";
import { CreationTaskSessionService } from "../../src/utility/task-session/creation-service.js";
import { loadProviderSettingsCatalog } from "../../src/main/provider-settings-catalog.js";

const adapter = { id: "openai-compatible", version: "1.0.0" };
const selection = (model_id: string) => ({ model_id, provider_id: "openai-compatible", profile_id: `provider_profile_${"a".repeat(26)}` });
function fixture(models: ReadonlyArray<{ id: string; state?: "supported" | "unsupported"; jsonHint?: boolean; capabilities?: ModelDescriptor["capabilities"]; verified?: boolean; pending?: boolean }>, planning?: string, textDefault?: string) {
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: textDefault ? { text: selection(textDefault) } : {},
    agent_defaults: planning ? { planning: selection(planning) } : {}, profiles: [{
      adapter, alias: "JSON selection", display_name: "JSON selection", provider_id: "openai-compatible", profile_id: selection("").profile_id,
      template_id: "openai-compatible", template_version: 1, enabled: true, config: {}, credential_kind: "bearer", credential_ref: `credential_${"b".repeat(26)}`,
      endpoint: { kind: "https", origin: "https://example.test", proxy: null }, result_origins: ["https://example.test"],
      limits: { concurrency: 1, connect_timeout_ms: 5000, first_byte_timeout_ms: 30000, idle_timeout_ms: 30000, max_attempts: 1, retry_base_delay_ms: 250, retry_max_delay_ms: 250, total_timeout_ms: 60000 },
      models: models.map(model => ({ adapter, model_id: model.id, provider_id: "openai-compatible", version: "1.0.0", verified: model.verified ?? true, ...(model.pending ? { catalog_status: "pending" as const } : {}),
        capabilities: model.capabilities ?? ["text"], input_modalities: ["text"], output_modalities: model.jsonHint ? ["text", "json"] : ["text"], parameter_schema: {} })),
    }],
  });
  const profile = snapshot.profiles[0]!;
  const proven = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: snapshot.defaults, agent_defaults: snapshot.agent_defaults,
    profiles: [{ ...profile, models: profile.models.map(model => {
      const state = models.find(input => input.id === model.model_id)?.state;
      return state === undefined ? model : { ...model, capability_observations: [{
        schema_version: 1, feature: "json_object", state, source: "probe",
        execution_fingerprint: modelCapabilityFingerprint(profile, model), observed_at: "2026-10-22T00:00:00.000Z",
        reason: state === "supported" ? "verified-json-object" : "unsupported-response-format",
      }] };
    }) }],
  });
  return snapshotFixture(proven);
}

function snapshotFixture(snapshot: ProviderConfigSnapshot, media: Pick<ProviderRegistryLease, "imageConfiguration" | "productionCapabilities"> = {}) {
  const state = { retained: 0, released: 0, restored: 0, resolved: [] as string[], generated: 0 };
  const unused = (): never => { throw Error("unrelated_provider_capability"); };
  let transform = (model: ModelDescriptor) => model;
  let transport: TextGenerationPort["generate"] = async () => { throw Error("unexpected_model_dispatch"); };
  const lease = (source: ProviderConfigSnapshot): ProviderRegistryLease => ({
    ...media, snapshot: source, snapshot_id: source.snapshot_id, defaults: source.defaults, workflow_catalog: [],
    catalog: source.profiles.flatMap(profile => profile.models.map(model => ({ alias: profile.alias, profile_id: profile.profile_id, model: transform(model) }))),
    retain: unused, release: () => { state.released++; }, resolveText: selected => {
      state.resolved.push(selected.model_id);
      return { generate: async (request, signal) => { state.generated++; return transport(request, signal); } };
    },
    resolveManagedText: unused, resolveTranscription: unused, resolveVision: unused, resolveImage: unused,
    videoInputRoles: unused, resolveVideo: unused, resolveSpeech: unused, resolveWorkflow: unused,
  });
  const factory = createAgentRuntimeFactory({ executionMode: "packaged", providerHost: {
    retainAgentCurrent: () => { state.retained++; return lease(snapshot); },
    restore: async original => { state.restored++; return lease(original); },
  } });
  return { factory, snapshot, state, transformCatalog(next: typeof transform) { transform = next; }, respond(next: typeof transport) { transport = next; } };
}

it("keeps Agent planning available with all reviewed default OpenAI Image models enabled", async () => {
  const text = fixture([{ id: "entry-model", state: "supported" }], "entry-model").snapshot;
  const visual = createProfileFromTemplate({ alias: "Controlled image", profile_id: `provider_profile_${"c".repeat(26)}`, template_id: "openai-image" });
  const snapshot = createProviderConfigSnapshot({ schema_version: 6, revision: 1, defaults: text.defaults, agent_defaults: text.agent_defaults,
    profiles: [...text.profiles, { ...visual, enabled: true, credential_ref: `credential_${"d".repeat(26)}` }] });
  const { factory } = snapshotFixture(snapshot, {
    imageConfiguration: selected => openAiImageConfigurationFor(selected.model_id),
    productionCapabilities: selected => openAiImageProductionCapabilityFor(selected.model_id),
  });
  const availability = await factory.availability();
  expect(availability).toMatchObject({ available: true, planning_default: selection("entry-model") });
  if (!availability.available) throw Error("planning_unavailable");
  expect(availability.capability_catalog.filter(row => row.provider_id === visual.provider_id).map(row => row.model_id).sort())
    .toEqual(visual.models.map(model => model.model_id).sort());
});

it("projects pending screenshot input verification alongside an already verified planning model", async () => {
  const f = fixture([{id:"entry-model", state:"supported"}], "entry-model");
  expect(await f.factory.availability()).toMatchObject({ available: true, capability_catalog: [expect.objectContaining({
    model_id: "entry-model",
    planning_capability: "supported",
    image_probe_state: "unknown",
  })] });
  expect(f.state.generated).toBe(0);
});

it.each(["discovered", "stored"] as const)("admits a %s DeepSeek planning default for an actual request while retaining unknown evidence", async source => {
  const models = parseTokenPlanOpenAiModelCatalog(new TextEncoder().encode(JSON.stringify({
    object: "list", data: [{ object: "model", id: "deepseek-v4.1-flash-1017" }],
  })));
  const profile = createProfileFromTemplate({ alias: "Current Token Plan", profile_id: selection("").profile_id, template_id: "aliyun-token-plan-personal" });
  const planning = { ...selection("deepseek-v4.1-flash-1017"), provider_id: "aliyun-token-plan" };
  const body = { schema_version: 6 as const, revision: 1, defaults: {}, agent_defaults: { planning },
    profiles: [{ ...profile, enabled: true, credential_ref: `credential_${"b".repeat(26)}`,
      models: source === "stored" ? models.map(model => model.model_id === planning.model_id ? { ...model, output_modalities: ["text" as const] } : model) : models,
    }],
  };
  const f = snapshotFixture(createProviderConfigSnapshot(source === "stored" ? loadProviderSettingsCatalog(body) : body));

  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: planning,
    capability_catalog: expect.arrayContaining([expect.objectContaining({ model_id: "deepseek-v4.1-flash-1017", planning_capability: "unknown", supports_structured_json: false })]),
  });
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(planning);
  creator?.release();
  expect(f.state.generated).toBe(0);
});

it("skips a verified text-only model when automatically selecting an Agent planning model", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }]);
  expect((await f.factory.selection())?.model_id).toBe("10-json");
  const planning = await f.factory.beginPlanning({ schema_version: 2, planning: null });
  expect(planning?.model_id).toBe("10-json"); planning?.release();
  const creator = await f.factory.beginCreation({ schema_version: 2, planning: null });
  expect(creator?.identity.selection).toEqual(selection("10-json")); creator?.release();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: ["10-json"], generated: 0 });
});

it("attempts an explicit unverified Agent model without silently replacing it with a proven model", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }]);
  const explicit = { schema_version: 2 as const, planning: selection("00-text-only") };
  expect((await f.factory.selection(explicit))?.model_id).toBe("00-text-only");
  const planning = await f.factory.beginPlanning(explicit);
  expect(planning?.model_id).toBe("00-text-only"); planning?.release();
  const creator = await f.factory.beginCreation(explicit);
  expect(creator?.identity.selection).toEqual(selection("00-text-only")); creator?.release();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: ["00-text-only"], generated: 0 });
});

it("keeps Agent configuration available while the only planning model is pending", async () => {
  const f = fixture([{ id: "00-text-only" }], "00-text-only");
  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: selection("00-text-only") });
  expect((await f.factory.selection())?.model_id).toBe("00-text-only");
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(selection("00-text-only")); creator?.release();
  expect(f.state).toMatchObject({ retained: 3, released: 3, resolved: ["00-text-only"], generated: 0 });
});

it("requires JSON authority in both the pinned snapshot and the leased descriptor", async () => {
  const f = fixture([{ id: "00-text-only", state: "supported" }]);
  f.transformCatalog(model => ({ ...model, capability_observations: undefined, output_modalities: ["text", "json"] }));
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.availability()).toMatchObject({ available: true, capability_catalog: [expect.objectContaining({ planning_capability: "unknown" })] });
  expect(f.state.resolved).toEqual([]);
});

it.each(["snapshot", "lease"] as const)("rejects actual unsupported evidence from the %s even when the other side is unknown", async side => {
  const f = fixture([{ id: "candidate", ...(side === "snapshot" ? { state: "unsupported" as const } : {}) }]);
  f.transformCatalog(model => side === "snapshot" ? { ...model, capability_observations: undefined } : {
    ...model, capability_observations: [{
      schema_version: 1, feature: "json_object", state: "unsupported", source: "probe",
      execution_fingerprint: modelCapabilityFingerprint(f.snapshot.profiles[0]!, model),
      observed_at: "2026-10-22T00:00:00.000Z", reason: "unsupported-response-format",
    }],
  });
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.beginCreation()).toBeUndefined();
  expect(f.state).toMatchObject({ resolved: [], generated: 0 });
});

it("rejects different execution fingerprints even when both descriptors have unknown evidence", async () => {
  const f = fixture([{ id: "candidate" }]);
  f.transformCatalog(model => ({ ...model, context_window_tokens: 65536 }));
  expect(await f.factory.selection()).toBeUndefined();
  expect(await f.factory.beginCreation()).toBeUndefined();
  expect(f.state).toMatchObject({ resolved: [], generated: 0 });
});

it("keeps an exact configured JSON planning default ahead of automatic alternatives", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }, { id: "20-json-default", state: "supported" }], "20-json-default");
  expect((await f.factory.selection())?.model_id).toBe("20-json-default");
  expect(await f.factory.availability()).toMatchObject({ available: true, planning_default: selection("20-json-default") });
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(selection("20-json-default")); creator?.release();
  expect(f.state.generated).toBe(0);
});

it("attempts an unverified global planning default while Automatic prefers a proven model", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }], "00-text-only");
  const available = await f.factory.availability();
  expect(available).toMatchObject({ available: true, planning_default: selection("00-text-only") });
  if (!available.available) throw Error("valid_task_override_hidden");
  expect(available.capability_catalog.find(model => model.model_id === "00-text-only")?.supports_structured_json).toBe(false);
  expect(available.capability_catalog.find(model => model.model_id === "10-json")?.supports_structured_json).toBe(true);
  expect((await f.factory.selection())?.model_id).toBe("00-text-only");
  expect((await f.factory.selection({ schema_version: 2, planning: null }))?.model_id).toBe("10-json");
  expect((await f.factory.selection({ schema_version: 2, planning: selection("10-json") }))?.model_id).toBe("10-json");
  expect(f.state.generated).toBe(0);
});

it("refuses to restore an unsupported creation model instead of changing its pinned identity", async () => {
  const f = fixture([{ id: "00-text-only", state: "unsupported" }, { id: "10-json", state: "supported" }]);
  const exact = selection("00-text-only");
  const identity = creationModelIdentitySchema.parse({ schema_version: 1, selection: exact, provider_snapshot: f.snapshot, snapshot_id: f.snapshot.snapshot_id,
    model_digest: createHash("sha256").update(`${exact.profile_id}\0${exact.provider_id}\0${exact.model_id}\0${f.snapshot.snapshot_id}`).digest("hex") });
  await expect(f.factory.restoreCreation(identity)).rejects.toThrow("creation_model_unavailable");
  expect(f.state).toMatchObject({ retained: 0, restored: 1, released: 1, resolved: [], generated: 0 });
});

it("accepts an exact ordinary text execution model independently of JSON planning proof", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }], "10-json", "10-json");
  const overrides = { schema_version: 2 as const, execution: { text: selection("00-text-only") } };
  const selected = await f.factory.selection(overrides);
  expect(selected?.resolved_model_policy.execution.text).toEqual(selection("00-text-only"));
  const planning = await f.factory.beginPlanning(overrides);
  expect(planning?.model_id).toBe("10-json");
  planning?.release();
  expect(f.state.generated).toBe(0);
});

it("preserves an ordinary text execution default while allowing explicit Automatic", async () => {
  const f = fixture([{ id: "00-text-only" }, { id: "10-json", state: "supported" }], "10-json", "00-text-only");
  expect((await f.factory.selection())?.resolved_model_policy.execution.text).toEqual(selection("00-text-only"));
  const available = await f.factory.availability();
  expect(available).toMatchObject({ available: true, capability_defaults: { text: selection("00-text-only") } });
  const automatic = await f.factory.selection({ schema_version: 2, execution: { text: null } });
  expect(automatic?.resolved_model_policy).toMatchObject({ schema_version: 2, execution: {}, automatic_execution: expect.arrayContaining(["text"]) });
  expect(automatic?.capability_catalog.map(model => model.model_id)).toEqual(["00-text-only", "10-json"]);
  expect(f.state.generated).toBe(0);
});

it("preserves plain text execution choices and defaults for creator proposals", async () => {
  const f = fixture([{ id: "00-text-only", capabilities: ["image", "text"] }, { id: "10-json", state: "supported" }], "10-json", "00-text-only");
  const creator = (await f.factory.beginCreation())!;
  const inputs = creator.executionInputs();
  expect(inputs.capability_catalog.find(model => model.model_id === "00-text-only")?.capabilities).toEqual(["image", "text"]);
  expect(inputs.capability_catalog.find(model => model.model_id === "10-json")?.capabilities).toEqual(["text"]);
  expect(inputs.capability_defaults.text).toEqual(selection("00-text-only"));
  creator.release();
  expect(f.state.generated).toBe(0);
});

it("admits an unknown configured model without promoting JSON modality hints to planning proof", async () => {
  const f = fixture([{ id: "arbitrary-current-model", jsonHint: true }], "arbitrary-current-model");
  expect(await f.factory.availability()).toMatchObject({
    available: true,
    planning_default: selection("arbitrary-current-model"),
    capability_catalog: [expect.objectContaining({ model_id: "arbitrary-current-model", planning_capability: "unknown", supports_structured_json: false })],
  });
  const planning = await f.factory.beginPlanning();
  expect(planning?.model_id).toBe("arbitrary-current-model"); planning?.release();
  const creator = await f.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(selection("arbitrary-current-model")); creator?.release();
  expect(f.state).toMatchObject({ resolved: ["arbitrary-current-model"], generated: 0 });
});


it("rejects bound unsupported proof while treating endpoint-stale proof as an unverified attempt", async () => {
  const unsupported = fixture([{ id: "unsupported", state: "unsupported", jsonHint: true }], "unsupported");
  expect(await unsupported.factory.availability()).toMatchObject({ available: true, capability_catalog: [expect.objectContaining({ planning_capability: "unsupported" })] });
  expect(await unsupported.factory.beginPlanning()).toBeUndefined();
  const supported = fixture([{ id: "supported", state: "supported" }], "supported");
  const stale = snapshotFixture(createProviderConfigSnapshot({ schema_version: 6, revision: 2, defaults: supported.snapshot.defaults, agent_defaults: supported.snapshot.agent_defaults,
    profiles: supported.snapshot.profiles.map(profile => ({ ...profile, endpoint: { kind: "https", origin: "https://changed.test", proxy: null }, result_origins: ["https://changed.test"] })),
  }));
  expect(await stale.factory.availability()).toMatchObject({ available: true, planning_default: selection("supported"), capability_catalog: [expect.objectContaining({ planning_capability: "unknown" })] });
  const creator = await stale.factory.beginCreation();
  expect(creator?.identity.selection).toEqual(selection("supported")); creator?.release();
  expect(stale.state.generated).toBe(0);
});

it("admits exact custom text planning proof without promoting catalog identity or other capabilities",async()=>{
 const f=fixture([{id:"custom-model",verified:false,state:"supported",capabilities:["image","text"]}],"custom-model","custom-model");
 expect(f.snapshot.profiles[0]!.models[0]!.verified).toBe(false);
 expect(await f.factory.availability()).toMatchObject({available:true,capability_catalog:[expect.objectContaining({model_id:"custom-model",capabilities:["text"],planning_capability:"supported"})]});
 expect((await f.factory.selection())?.model_id).toBe("custom-model");
 const creator=await f.factory.beginCreation();expect(creator?.identity.selection.model_id).toBe("custom-model");creator?.release();
 expect(f.state.generated).toBe(0);
});
it("does not expose product catalog placeholders as available text candidates",async()=>{
 const f=fixture([{id:"pending-catalog",verified:false,pending:true}]);
 expect(await f.factory.selection()).toBeUndefined();
 expect(await f.factory.availability()).toMatchObject({available:false});
 expect(f.state.generated).toBe(0);
});

it("runs the original createAgent then send request with an unknown Automatic model and retains its JSON contract", async () => {
  const f = fixture([{ id: "unverified" }]);
  const requests: Parameters<TextGenerationPort["generate"]>[0][] = [];
  f.respond(async request => {
    requests.push(request);
    return { adapter, diagnostics: [], response_format: "json", response: {
      schema_version: 2, type: "reply", assistant_message: "Which style should the video use?", rolling_summary: "Style is unresolved", planning_intent: "none",
    } };
  });
  const root = await mkdtemp(join(tmpdir(), "onepix-unverified-creation-"));
  try {
    const clock = { now: () => new Date("2026-10-23T00:00:00.000Z") };
    const metadata = new FileTaskSessionStore(root);
    const forbidden = async (): Promise<never> => { throw Error("unexpected execution"); };
    const entry = new DesktopCreationEntry({
      root, clock, metadata,
      workspaces: { load: async () => undefined },
      tasks: { loadRun: async () => undefined, loadMetadata: async () => undefined },
      artifacts: { list: async () => [], get: async () => undefined },
      kernel: { cancel: forbidden, startWithAcceptance() { throw Error("unexpected media"); } },
      snapshots: { retainForTasks: forbidden },
    });
    const skill = await loadCurrentScriptToVideoSkill();
    entry.controller.dependencies.runners = new DesktopCreationRunnerFactory({
      entry, runtime: f.factory, commands: async () => [], skills: { resolve: () => skill }, verifyArtifact: forbidden,
      catalogChanges: async (scope, after_revision) => ({ schema_version: 1, scope, system_inventory_digest: "a".repeat(64), after_revision, through_revision: after_revision, catalog_revision: after_revision, items: [] }),
    });
    const service = new CreationTaskSessionService({ entry, metadata, clock, planner: {
      recoverGenerate: forbidden, approve: forbidden, cancel: forbidden, reject: forbidden, get: forbidden, plan: forbidden,
    } });
    const id = `task_session_${"a".repeat(26)}`;
    const created = await service.createAgent({
      schema_version: 1, task_session_id: id, idempotency_key: `task_session_operation_${"b".repeat(26)}`,
      display_title: "New task", output_policy: "global", agent_composition: { schema_version: 3, source_selections: { knowledge: [], skills: [] } },
      creation_authorization: { schema_version: 1, execution_policy: { mode: "plan_review" }, capabilities: ["standard"], budget: { max_calls: 8, cost_policy: { kind: "unknown_allowed" } } },
    });
    expect(f.state.generated).toBe(0);
    const sent = await service.send({ schema_version: 1, task_session_id: id, expected_revision: created.revision, idempotency_key: `task_session_operation_${"c".repeat(26)}`, message: "Create a short video" });
    expect(sent.conversation).toEqual(expect.arrayContaining([expect.objectContaining({ payload: expect.objectContaining({ type: "assistant.reply", message: "Which style should the video use?" }) })]));
    expect(f.state.generated).toBe(1);
    expect(requests[0]).toMatchObject({ selection: selection("unverified"), response_format: "json", reasoning: { mode: "auto", effort: "high" } });
    expect(await f.factory.availability()).toMatchObject({ capability_catalog: [expect.objectContaining({ planning_capability: "unknown", supports_structured_json: false })] });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("continues to reject an invalid original model response after admitting an unknown candidate", async () => {
  const f = fixture([{ id: "unverified" }]);
  f.respond(async () => ({ adapter, diagnostics: [], response_format: "json", response: { schema_version: 2, type: "reply", assistant_message: 123 } }));
  const creator = await f.factory.beginCreation();
  expect(creator).toBeDefined();
  try {
    const turn = parseCreationTurn({ schema_version: 2, task_session_id: `task_session_${"a".repeat(26)}`, scope: "global", current_stage: "research", phase: "working",
      execution_policy: { schema_version: 1, mode: "interactive" }, document: creationFixture(), messages: [{ role: "user", text: "Create a video", previews: [] }], tools: [], observations: [], resource_catalog: catalogFixture(0), remaining_model_calls: 1, remaining_tool_calls: 0 });
    await expect(creator!.decisions.decide(turn, { signal: new AbortController().signal })).rejects.toBeInstanceOf(CreationDecisionOutputFailure);
    expect(f.state.generated).toBe(1);
  } finally { creator?.release(); }
});

it("pins task thinking intent and context limits while keeping a new combination unknown until its actual request", async () => {
  const base = fixture([{ id: "declared-model" }], "declared-model").snapshot;
  const original = base.profiles[0]!;
  const descriptor = { ...original.models[0]!, context_window_tokens: 65536, reasoning_capability: { schema_version: 1 as const, dialect: "reasoning-effort" as const, efforts: ["low", "high", "max"] as const, json_mode: "supported" as const } };
  const profile = { ...original, models: [descriptor] };
  const model = { ...descriptor, capability_observations: [{ schema_version: 1 as const, feature: "json_object" as const, state: "supported" as const, source: "probe" as const, execution_fingerprint: modelCapabilityFingerprint(profile, descriptor), observed_at: "2026-10-22T00:00:00.000Z", reason: "verified-json-object" as const }] };
  const f = snapshotFixture(createProviderConfigSnapshot({ schema_version: 6, revision: 2, defaults: base.defaults, agent_defaults: base.agent_defaults, profiles: [{ ...profile, models: [model] }] }));
  const selected = await f.factory.selection({ schema_version: 2, reasoning_mode: "fast" });
  expect(selected).toMatchObject({ reasoning: { mode: "fast", effort: "high" }, context_window_tokens: 65536, resolved_model_policy: { reasoning_mode: "fast" } });
  expect(selected?.capability_catalog[0]?.planning_configurations?.fast.state).toBe("unknown");
  const creator = await f.factory.beginCreation({ schema_version: 2, reasoning_mode: "fast" });
  expect(creator?.identity.reasoning_mode).toBe("fast");
  creator?.release();
  const restored = await f.factory.restoreCreation(creator!.identity);
  expect(restored.identity.reasoning_mode).toBe("fast");
  restored.release();
  expect(f.state.generated).toBe(0);
});
