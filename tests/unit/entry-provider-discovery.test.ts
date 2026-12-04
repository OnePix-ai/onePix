import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createProfileFromTemplate, ProviderConcurrencyRegistry, verifyModelJsonObjectCapability } from "@onepix/provider-adapters";
import { openAiModelsListSchema } from "../../packages/provider-adapters/src/llm/response.js";
import { listenProductEntryModel } from "../e2e/fixtures/product-entry-model.js";
import { listenWholeUpgradeMixedModel } from "../e2e/fixtures/whole-upgrade-mixed-model.js";
import { configureEntryTextProvider } from "../e2e/support/entry-text-provider.js";
import { createHash } from "node:crypto";
import { creationDecisionSchema } from "@onepix/agent-contracts";
import { assertCreationContinuityGraph, creationContinuityReadiness } from "@onepix/domain";
import { creationFixture } from "../../packages/application/test/creation-fixture.js";

afterEach(() => vi.unstubAllGlobals());
function publicProviders(models = ["entry-model"], state = "supported") {
  const order: string[] = [], profile_id = "provider_profile_01j10000000000000000000000";
  const providers = {
    create: vi.fn(async () => { order.push("create"); return { profile_id }; }),
    update: vi.fn(async () => { order.push("update"); }),
    refreshModels: vi.fn(async () => { order.push("refresh"); return { models: models.map(model_id => ({ model_id })) }; }),
    setDefault: vi.fn(async () => { order.push("default"); }),
    probeModelCapabilities: vi.fn(async () => { order.push("probe"); return { observation: { state, reason: "request-failed" } }; }),
  };
  vi.stubGlobal("window", { onePix: { providers } });
  return { providers, order, profile_id };
}
it("discovers and actually probes the exact configured entry model before creation", async () => {
  const { providers, order, profile_id } = publicProviders();
  await configureEntryTextProvider({ alias: "Controlled text", origin: "http://127.0.0.1:9988" });
  expect(order).toEqual(["create", "update", "refresh", "default", "probe"]);
  expect(providers.update).toHaveBeenCalledExactlyOnceWith({ profile_id, enabled: true, endpoint: { origin: "http://127.0.0.1:9988" }, model_ids: ["entry-model"] });
  expect(providers.probeModelCapabilities).toHaveBeenCalledExactlyOnceWith({ schema_version: 1, profile_id, model_id: "entry-model", reuse_verified: true,
    probe_authorization: { allow_unknown_cost: true, max_calls: 1 } });
});

it("declares the actual independent mixed-source shot graph before requesting composition", async () => {
  const parent = resolve("test-results/playwright"); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "entry-mixed-graph-")), inputs = { "brief.txt": Buffer.from("Preserve the original project sources."), "brand.png": Buffer.from("image source"), "motion.mp4": Buffer.from("native video source"), "voice.wav": Buffer.from("locked original audio") };
  const model = await listenWholeUpgradeMixedModel(join(root, "model.jsonl"), inputs);
  const document = creationFixture(); document.shots = []; document.artifacts = []; document.audio_tracks = []; document.resource_bindings = []; document.timeline = { clips: [] }; delete document.continuity;
  model.setRoot("root_project_fixture");
  const observations: { operation_id: string; tool: { id: string; version: string }; status: string; output: unknown }[] = [];
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  let selected: keyof typeof inputs = "brief.txt", draft: ReturnType<typeof creationDecisionSchema.parse> | undefined;
  try {
    for (let step = 0; step <= 7; step++) {
      const turn = { capabilities: [], trusted_state: { task_session_id: "task_session_fixture" }, current_document: document, conversation: [{ role: "user", text: "Use the independent original project sources directly." }],
        available_tools: ["workspace.read", "workspace.import", "creation.source.adopt", "creation.compose"].map(id => ({ tool: { id, version: "1.0.0" } })), evidence: { observations } };
      const response = await fetch(`${model.origin}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: [{ content: `${JSON.stringify(turn)}\n\n[OUTPUT_JSON_SCHEMA]` }] }) });
      expect(response.status).toBe(200);
      const wire = await response.json() as { choices: { message: { content: string } }[] };
      const decision = creationDecisionSchema.parse(JSON.parse(wire.choices[0]!.message.content));
      if (decision.type !== "command") { draft = decision; break; }
      let output: unknown;
      if (decision.tool.id === "workspace.read") output = { text: inputs["brief.txt"].toString(), sha256: sha(inputs["brief.txt"]) };
      else if (decision.tool.id === "workspace.import") {
        const path = decision.input !== null && typeof decision.input === "object" && "path" in decision.input ? decision.input.path : undefined;
        const source = (["brief.txt", "brand.png", "motion.mp4", "voice.wav"] as const).find(name => name === path);
        if (!source) throw Error("Exact original import path required");
        selected = source;
        output = { status: "committed", operation_id: `workspace_operation_${step}`, resource: { digest: sha(inputs[selected]) } };
      } else output = { artifact: { schema_version: 1, id: `art_${String(step).repeat(26)}`, task_id: "task_fixture", kind: selected === "brand.png" ? "image" : selected === "motion.mp4" ? "video" : "audio", digest: sha(inputs[selected]) } };
      observations.push({ operation_id: `observed_${step}`, tool: decision.tool, status: "succeeded", output });
    }
    expect(draft?.type).toBe("revise_document");
    if (draft?.type !== "revise_document" || draft.document.work_kind !== "video") throw Error("Actual mixed draft required");
    const actualDraft = draft.document;
    expect(creationContinuityReadiness(actualDraft)).toEqual([]);
    expect(() => assertCreationContinuityGraph(actualDraft, ["mixed_shot_0", "mixed_shot_1", "mixed_shot_2"])).not.toThrow();
    expect(actualDraft.brief.output.duration_frames).toBe(1800);
    expect(actualDraft.audio_tracks[0]).toMatchObject({ role: "source", locked: true, clips: [{ duration_frames: 1800, gain: 1 }] });
  } finally { await model.close(); }
});
it("rejects missing catalog models and inconclusive probes without inventing verified state", async () => {
  const missing = publicProviders(["other-model"]);
  await expect(configureEntryTextProvider({ alias: "Controlled text", origin: "http://127.0.0.1:9988" })).rejects.toThrow("entry_model_catalog_missing");
  expect(missing.providers.probeModelCapabilities).not.toHaveBeenCalled();
  const inconclusive = publicProviders(["entry-model"], "unknown");
  await expect(configureEntryTextProvider({ alias: "Controlled text", origin: "http://127.0.0.1:9988" })).rejects.toThrow("entry_model_probe:request-failed");
  expect(inconclusive.providers.update).toHaveBeenCalledTimes(1);
});

it("keeps the default script's three feedback rounds within the actual review decision contract", async () => {
  const parent = resolve("test-results/playwright"); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "entry-script-review-"));
  const model = await listenProductEntryModel(join(root, "model.jsonl"), { resourceKinds: [] });
  const original = "Create a short video. Review the script before producing any media. Keep source facts accurate.";
  let document = creationFixture(); document.shots = []; document.artifacts = []; document.resource_bindings = []; document.timeline = { clips: [] }; delete document.continuity;
  const decide = async (stage: string, text: string) => {
    const envelope = { capabilities: [], trusted_state: { task_session_id: "task_session_fixture", current_stage: stage, phase: "planning" }, current_document: document,
      current_user_request: { event_id: "current-request", sequence: text === original ? 0 : 1, text },
      conversation: [
        ...(text === original ? [] : [{ role: "user", text: original }]),
        { role: "user", text_ref: "current_user_request.text" },
      ], available_tools: [], evidence: { observations: [] } };
    const response = await fetch(`${model.origin}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ content: `${JSON.stringify(envelope)}\n\n[OUTPUT_JSON_SCHEMA]` }] }) });
    expect(response.status).toBe(200);
    const wire = await response.json() as { choices: { message: { content: string } }[] };
    return creationDecisionSchema.parse(JSON.parse(wire.choices[0]!.message.content));
  };
  try {
    for (const stage of ["brief", "research"]) expect(await decide(stage, original)).toMatchObject({ type: "submit_review", stage, document_revision: document.revision, artifacts: [] });
    const revisions = [original, "Revision 1: Open with the source fact.", "Revision 2: Explain the second sentence more clearly.", "Revision 3: End with a concrete next step."];
    for (const [index, text] of revisions.entries()) {
      const revision = await decide("script", text);
      expect(revision.type).toBe("revise_document");
      if (revision.type !== "revise_document" || revision.document.work_kind !== "video") throw Error("Actual script revision required");
      document = revision.document;
      expect(document.revision).toBe(index + 1);
      expect(document.shots).toEqual([]);
      expect(document.artifacts).toHaveLength(index + 1);
      expect(document.artifacts.at(-1)).toMatchObject({ id: "entry_script", revision: index, kind: "text", content: index ? text : "Opening: onePix keeps the source facts. Ending: make the next step clear." });
      expect(creationContinuityReadiness(document)).toEqual([]);
      expect(await decide("script", text)).toMatchObject({ type: "submit_review", stage: "script", document_revision: document.revision,
        artifacts: document.artifacts.map(({ id, revision }) => ({ id, revision })) });
    }
    expect(model.calls).toHaveLength(10);
  } finally { await model.close(); }
});

it.each(["resource", "mixed"] as const)("serves native catalog and exact nonce proof without consuming %s creation state", async kind => {
  const parent = resolve("test-results/playwright"); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, `entry-discovery-${kind}-`));
  const model = kind === "resource" ? await listenProductEntryModel(join(root, "model.jsonl"), { resourceKinds: [] }) : await listenWholeUpgradeMixedModel(join(root, "model.jsonl"), {});
  try {
    const catalog = await fetch(`${model.origin}/v1/models`); expect(catalog.status).toBe(200);
    expect(openAiModelsListSchema.parse(await catalog.json()).data.map(row => row.id)).toEqual(["entry-model"]);
    const created = createProfileFromTemplate({ alias: "Native local discovery", template_id: "ollama", profile_id: "provider_profile_01j10000000000000000000000" });
    const profile = { ...created, enabled: true, endpoint: { kind: "local-http" as const, origin: model.origin, proxy: null }, models: [{ ...created.models[0]!, model_id: "entry-model" }] };
    const clock = { now: () => Date.now(), setTimeout: (fn: () => void, delay: number) => setTimeout(fn, delay), clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
    let requests = 0;
    const observation = await verifyModelJsonObjectCapability(profile, profile.models[0]!, {
      clock, concurrency: new ProviderConcurrencyRegistry(clock), snapshot_id: `provider_snapshot_${"b".repeat(64)}`,
      http: { async request(input, signal) { requests++; if (!("target" in input)) throw Error("Exact native target required");
        const response = await fetch(String(input.target), { method: input.method, headers: input.headers, ...(input.body ? { body: Buffer.from(input.body) } : {}), signal });
        return { status: response.status, headers: {}, body: new Uint8Array(await response.arrayBuffer()) }; } },
    }, new AbortController().signal);
    expect(observation).toMatchObject({ state: "supported", source: "probe", reason: "verified-json-object" });
    expect(requests).toBe(1); expect(model.calls).toEqual([]);
    if (kind === "resource") {
      const complete = async (content: string) => {
        const response = await fetch(`${model.origin}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "entry-model", messages: [{ role: "user", content }] }) });
        expect(response.status).toBe(200);
        const result = await response.json() as { choices: { message: { content: string } }[] };
        return result.choices[0]!.message.content;
      };
      const output = await complete("Perform only the effect-free text method for the exact library opening fact.");
      expect(output).toBe("Library opened in 1998.");
      expect(JSON.parse(await complete(`Judge the exact original input and output\n${JSON.stringify({ input: "Keep the library opening year 1998.", output, criteria: [{ id: "date" }] })}`)))
        .toEqual({ checks: [{ id: "date", passed: true, evidence: "Observed exact output: Library opened in 1998." }] });
    }
    const priorCalls = model.calls.length;
    const invalid = await fetch(`${model.origin}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "entry-model", messages: [{ role: "user", content: "Claim JSON support without the exact native probe." }] }) });
    expect(invalid.status).toBe(400); await invalid.arrayBuffer(); expect(model.calls).toHaveLength(priorCalls);
  } finally { await model.close(); }
});
