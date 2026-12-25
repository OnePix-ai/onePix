import { requireVideoCreationDocument } from "@onepix/domain";
import { describe, expect, it } from "vitest";
import {
  videoCreationDocumentSchema,
  resourceRefSchema,
  type CreationAudioTrack,
  type VideoCreationDocumentV2,
  type ExecutionPolicyV1,
} from "@onepix/domain";
import {
  CreationSessionService,
  creationStateSchema,
  type CreationStateV2,
  type CreationSessionStore,
  type BeginDirectGenerationInput,
} from "../src/creation/index.js";
import { creationFixture } from "./creation-fixture.js";
import { stylePlanInputFixture, stylePlanDigest } from "./style-plan-fixture.js";
import { buildResolvedStylePlan } from "../src/creation/resolved-style-plan.js";
export const id = `task_session_${"a".repeat(26)}`;
export const clock = {
  now: () => new Date("2026-09-07T00:00:00.000Z")
};
export function createInput(policy: ExecutionPolicyV1 = {
  schema_version: 1,
  mode: "interactive"
}) {
  return {
    task_session_id: id,
    scope: "global" as const,
    document: videoCreationDocumentSchema.parse(creationFixture()),
    execution_policy: policy,
    resource_catalog_revision: 0
  };
}
class MemoryStore implements CreationSessionStore {
  state?: CreationStateV2;
  documents = new Map<number, VideoCreationDocumentV2>();
  async get() {
    return this.state && creationStateSchema.parse(this.state);
  }
  async getDocument(_id: string, revision: number) {
    const doc = this.documents.get(revision);
    return doc && videoCreationDocumentSchema.parse(doc);
  }
  async save(state: CreationStateV2, expected: number | null) {
    if ((this.state?.revision ?? null) !== expected) {
      return false;
    }
    this.state = creationStateSchema.parse(state);
    this.documents.set(state.document.revision, videoCreationDocumentSchema.parse(state.document));
    return true;
  }
}
it.each(["automatic-text","custom-text","timing","provenance"] as const)("canonical wording commits admit only authenticated automatic cue text: %s",async change=>{
 const store=new MemoryStore(),service=new CreationSessionService({store,clock}),document=creationFixture();
 const ref=resourceRefSchema.parse({schema_version:1,task_id:"task_canonical",id:`res_${"a".repeat(26)}`,digest:"a".repeat(64)});
 document.production={schema_version:1,recipe:{id:"short-drama",version:"1.0.0"},screenplay:ref,snapshot:ref};
 const shot=document.shots[0]!;
 shot.performance={schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:[{utterance_id:"line_a",delivery:"narration"},{utterance_id:"line_b",delivery:"narration"}],speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"};
 shot.dialogue_captions={schema_version:1,cues:[{utterance_id:"line_a",text:"canonical",start_frame:1,duration_frames:20,text_source:"screenplay",timing_source:"clock"},{utterance_id:"line_b",text:"custom",start_frame:30,duration_frames:20,text_source:"custom",timing_source:"clock"}]};
 await service.create({...createInput(),document});
 const before=(await service.get(id))!,after=structuredClone(document);after.revision++;
 after.production!.screenplay=resourceRefSchema.parse({...ref,digest:"b".repeat(64)});after.production!.screenplay_revision=resourceRefSchema.parse({...ref,digest:"c".repeat(64)});
 if(change==="custom-text")after.shots[0]!.dialogue_captions!.cues[1]!.text="unauthorized";
 else if(change==="timing")after.shots[0]!.dialogue_captions!.cues[0]!.start_frame=2;
 else if(change==="provenance")after.shots[0]!.dialogue_captions!.cues[1]!.text_source="screenplay";
 else after.shots[0]!.dialogue_captions!.cues[0]!.text="revised canonical";
 let verified=0;const result=service.reviseCanonicalScreenplay({task_session_id:id,operation_id:"canonical_wording",expected_revision:before.revision,source_snapshot:ref,document:after},async()=>{verified++;});
 if(change==="automatic-text"){await result;expect(verified).toBeGreaterThan(0);expect((await service.get(id))!.document).toEqual(after);}
 else{await expect(result).rejects.toThrow();expect((await service.get(id))!.document).toEqual(before.document);}
});
const command = (revision: number, operation_id: string) => ({
  task_session_id: id,
  expected_revision: revision,
  operation_id
});
const caption = (revision: number, value = `caption ${revision}`) => ({
  ...command(revision, `edit-${revision}`),
  edit: {
    type: "set_caption" as const,
    expected_revision: revision,
    shot_id: "shot_3",
    caption: value
  }
});
async function setup(policy?: ExecutionPolicyV1) {
  const store = new MemoryStore();
  const service = new CreationSessionService({
    store,
    clock
  });
  await service.create(createInput(policy));
  return {
    store,
    service
  };
}
describe("new direct generation", () => {
  const request = { ...command(0, "new_direct_generation"), schema_version: 1 as const, task_id: "task_new_generation", request_digest: "a".repeat(64), document_revision: 0 };
  const begin = (service: CreationSessionService, input: BeginDirectGenerationInput) =>
    service.beginDirectGeneration(input);
  it("replaces the new generation's style closure without retaining obsolete dependencies or changing source history", async () => {
    const { service, store } = await setup({ schema_version: 1, mode: "direct", submitted_input_revision: 0 });
    const ref = { kind: "style" as const, id: "neutral_style", scope: { kind: "global" as const }, revision: 1, digest: "d".repeat(64) };
    const obsolete = { ...ref, id: "obsolete_layout", revision: 0, digest: "e".repeat(64) };
    const knowledge = { ref: { ...ref, kind: "knowledge" as const, id: "source_knowledge" } };
    const original = (await service.get(id))!.document;
    original.resource_bindings = [{ ref, dependencies: [obsolete] }, knowledge];
    original.style_selection = { schema_version: 1, preset: ref };
    store.state!.document = videoCreationDocumentSchema.parse(original);
    store.documents.set(0, videoCreationDocumentSchema.parse(original));
    const next = { ...request, style: { bindings: [{ ref }], selection: { schema_version: 1 as const, preset: ref } } };

    const receipt = await begin(service, next);
    const state = (await service.get(id))!;
    expect(state.document.resource_bindings).toEqual([knowledge, { ref }]);
    expect(state.document.style_selection).toEqual(next.style.selection);
    expect(state.document.revision).toBe(1);
    expect(state.session.execution_policy).toEqual({ schema_version: 1, mode: "direct", submitted_input_revision: 1 });
    expect(await store.getDocument(id, 0)).toEqual(original);
    expect(await begin(service, next)).toEqual(receipt);
    await expect(begin(service, { ...next, style: { ...next.style, bindings: [{ ref, dependencies: [obsolete] }] } }))
      .rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
  });
  it.each(["inherited", "rebound"] as const)("clears old shot styles when resetting the graph with a %s task selection", async source => {
    const { service, store } = await setup({ schema_version: 1, mode: "direct", submitted_input_revision: 0 });
    const styleInput = stylePlanInputFixture(), ref = { ...styleInput.root, kind: "style" as const }, layout = { ...styleInput.neutral, kind: "style" as const };
    const taskSelection = { schema_version: 1 as const, preset: ref, components: { layout, art: null, camera: null } };
    const selection = { ...taskSelection, shots: [{ shot_id: "shot_0", components: { layout } }, { shot_id: "shot_1", components: { layout, art: null } }] };
    const shots = [{ id: "shot_0", kind: "video" as const, existing: false, locked: false }];
    expect(() => buildResolvedStylePlan({ ...styleInput, selection, shots }, stylePlanDigest)).toThrow("Style override references an unknown stable shot");
    const original = requireVideoCreationDocument((await service.get(id))!.document);
    original.shots = original.shots.slice(0, 2).map((shot, index) => ({ ...shot, id: `shot_${index}` }));
    original.timeline.clips = original.timeline.clips.slice(0, 2).map((clip, index) => ({ ...clip, shot_id: `shot_${index}` }));
    original.brief.output.duration_frames = 400;
    original.style_selection = selection;
    store.state!.document = videoCreationDocumentSchema.parse(original);
    store.documents.set(0, videoCreationDocumentSchema.parse(original));
    const next = { ...request, ...(source === "rebound" ? { style: { bindings: [{ ref }], selection } } : {}) };

    const receipt = await begin(service, next);
    const state = (await service.get(id))!;
    expect(state.document.style_selection).toEqual(taskSelection);
    expect(buildResolvedStylePlan({ ...styleInput, selection: state.document.style_selection!, shots }, stylePlanDigest).shots.map(shot => shot.shot_id)).toEqual(["shot_0"]);
    expect(requireVideoCreationDocument(state.document).shots).toEqual([]);
    expect(state.document.artifacts).toEqual(original.artifacts);
    expect(await store.getDocument(id, 0)).toEqual(original);
    expect(await begin(service, next)).toEqual(receipt);
  });
  it("starts a fresh editable version while preserving the original work and immutable source history", async () => {
    const { service, store } = await setup({ schema_version: 1, mode: "direct", submitted_input_revision: 0 });
    const original = (await service.get(id))!.document;
    requireVideoCreationDocument(original).shots[0]!.locked = { visual: true, duration: true, caption: true };
    requireVideoCreationDocument(original).shots[0]!.caption = "Original caption";
    requireVideoCreationDocument(original).audio_tracks = [{ id: "original_sound", role: "narration", locked: true, clips: [{ id: "sound", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 100, source_in_frame: 0, gain: 1 }] }];
    original.resource_bindings.push({ ref: { kind: "knowledge", id: "work_knowledge", scope: { kind: "global" }, revision: 1, digest: "b".repeat(64) } });
    store.state!.document = videoCreationDocumentSchema.parse(original);
    store.documents.set(0, videoCreationDocumentSchema.parse(original));
    const receipt = await begin(service, request), state = (await service.get(id))!;
    expect(state.document).toMatchObject({ id: original.id, revision: 1, shots: [], timeline: { clips: [] }, audio_tracks: [], artifacts: original.artifacts });
    expect(state.document.resource_bindings).toEqual(original.resource_bindings.filter(binding => binding.target_shot_id === undefined));
    expect(state.session).toMatchObject({ current_stage: "brief", phase: "working", execution_policy: { mode: "direct", submitted_input_revision: 1 } });
    expect(await store.getDocument(id, 0)).toEqual(original);
    expect(await begin(service, request)).toEqual(receipt);
    expect((await service.get(id))!.document.revision).toBe(1);
    await expect(begin(service, { ...request, request_digest: "c".repeat(64) })).rejects.toMatchObject({ code: "OPERATION_ID_REUSED" });
    await expect(begin(service, { ...request, operation_id: "stale_generation" })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  });
  it("starts a genuinely fresh generation without carrying the previous short-drama seal into ordinary video creation",async()=>{
    const {service,store}=await setup({schema_version:1,mode:"direct",submitted_input_revision:0}),original=requireVideoCreationDocument((await service.get(id))!.document);
    const {resourceRefSchema}=await import("@onepix/domain"),reference=resourceRefSchema.parse({schema_version:1,task_id:`task_${"p".repeat(26)}`,id:`res_${"s".repeat(26)}`,digest:"a".repeat(64)});original.production={schema_version:1,recipe:{id:"short-drama",version:"1.0.0"},screenplay:reference,snapshot:reference};store.state!.document=videoCreationDocumentSchema.parse(original);store.documents.set(0,videoCreationDocumentSchema.parse(original));await begin(service,request);expect(requireVideoCreationDocument((await service.get(id))!.document).production).toBeUndefined();expect((await store.getDocument(id,0))!.production).toEqual(original.production);expect((await service.get(id))!.document.artifacts).toEqual(original.artifacts);
  });
  it.each<ExecutionPolicyV1>([{ schema_version: 1, mode: "interactive" }, { schema_version: 1, mode: "plan_review", approved_plan_revision: 0 }])("does not reset a $mode creative work", async policy => {
    const { service } = await setup(policy), before = await service.get(id);
    await expect(begin(service, request)).rejects.toMatchObject({ code: "AUTHORIZATION_DENIED" });
    expect(await service.get(id)).toEqual(before);
  });
  it("does not replace an active original generation", async () => {
    const { service, store } = await setup({ schema_version: 1, mode: "direct", submitted_input_revision: 0 });
    store.state!.operations.push({ id: "original_pipeline", stage: "brief", document_revision: 0, input_revision: 0, input_digest: "a".repeat(64), capability: "standard", resource_versions: [], estimated_cost: { kind: "known", microunits: 0 }, provider_id: "kernel", authorization: { input_revision: 0, approved_plan_revision: null, max_calls: 1, max_cost_microunits: 0 }, status: "running", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString(), dispatched_at: clock.now().toISOString(), outcome: { status: "running" } });
    const before = await service.get(id);
    await expect(begin(service, request)).rejects.toMatchObject({ code: "ACTIVE_OPERATION" });
    expect(await service.get(id)).toEqual(before);
  });
});
describe("creation sessions", () => {
  it("commits edits once, binds idempotency to payload and rejects stale parallel edits", async () => {
    const { service } = await setup();
    const initial = await service.get(id);
    const receipt = await service.edit(caption(0));
    expect(requireVideoCreationDocument((await service.get(id))?.document).shots[0]?.selected_visual).toEqual(requireVideoCreationDocument(initial?.document).shots[0]?.selected_visual);
    expect(await service.edit(caption(0))).toEqual(receipt);
    await expect(service.edit(caption(0, "different"))).rejects.toMatchObject({
      code: "OPERATION_ID_REUSED"
    });
    const results = await Promise.allSettled([service.edit(caption(1)), service.edit({
        ...caption(1, "racing"),
        operation_id: "race"
      })]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  });
  it("reviews only the latest revision and invalidates pending review on edit", async () => {
    const { service } = await setup();
    for (let i = 0; i < 3; i++) {
      await service.edit(caption(i));
    }
    const review = {
      ...command(3, "review"),
      stage: "brief" as const,
      document_revision: 3,
      artifacts: [],
      summary: "Preview"
    };
    await expect(service.submitReview({
      ...review,
      document_revision: 2
    })).rejects.toMatchObject({
      code: "REVIEW_CONFLICT"
    });
    await service.submitReview(review);
    await expect(service.confirmReview({
      ...command(4, "old"),
      stage: "brief",
      document_revision: 2
    })).rejects.toMatchObject({
      code: "REVIEW_CONFLICT"
    });
    await service.edit({
      ...caption(3),
      expected_revision: 4
    });
    await expect(service.confirmReview({
      ...command(5, "confirm"),
      stage: "brief",
      document_revision: 3
    })).rejects.toMatchObject({
      code: "REVIEW_CONFLICT"
    });
    await service.submitReview({
      ...review,
      ...command(5, "review-new"),
      document_revision: 4
    });
    await service.confirmReview({
      ...command(6, "confirm-new"),
      stage: "brief",
      document_revision: 4
    });
    expect((await service.get(id))?.session.confirmations[0]).toMatchObject({
      document_revision: 4,
      confirmed_at: clock.now().toISOString()
    });
  });
  it.each<ExecutionPolicyV1>([{
      schema_version: 1,
      mode: "direct",
      submitted_input_revision: 0
    }, {
      schema_version: 1,
      mode: "plan_review",
      approved_plan_revision: 4
    }, {
      schema_version: 1,
      mode: "interactive",
      auto_advance_through: "script"
    }])("advances authorized policies without fictional confirmations: %j", async (policy) => {
    const { service } = await setup(policy);
    await service.submitReview({
      ...command(0, "review"),
      stage: "brief",
      document_revision: 0,
      artifacts: [],
      summary: "Ready"
    });
    const state = await service.get(id);
    expect(state?.session.current_stage).toBe("research");
    expect(state?.session.pending_review).toBeUndefined();
    expect(state?.session.confirmations).toEqual([]);
  });
  it("waits interactively and never advances an unapproved plan", async () => {
    const { service } = await setup();
    await service.submitReview({
      ...command(0, "review"),
      stage: "brief",
      document_revision: 0,
      artifacts: [],
      summary: "Ready"
    });
    expect((await service.get(id))?.session.pending_review).toBeDefined();
    const other = await setup({
      schema_version: 1,
      mode: "plan_review",
      approved_plan_revision: null
    });
    await expect(other.service.submitReview({
      ...command(0, "review"),
      stage: "brief",
      document_revision: 0,
      artifacts: [],
      summary: "Ready"
    })).rejects.toMatchObject({
      code: "REVIEW_CONFLICT"
    });
  });
  it("undoes and redoes content with monotonic revisions and retained artifact digests", async () => {
    const { service } = await setup();
    const original = (await service.get(id))!.document;
    await service.edit(caption(0));
    await service.undo(command(1, "undo"));
    expect((await service.get(id))?.document).toEqual({
      ...original,
      revision: 2
    });
    await service.redo(command(2, "redo"));
    expect((await service.get(id))?.document).toMatchObject({
      revision: 3,
      artifacts: original.artifacts
    });
  });
  it("preserves work on policy switch and blocks active operations and edits", async () => {
    const { service, store } = await setup();
    const doc = store.state!.document;
    await service.setPolicy({
      ...command(0, "policy"),
      execution_policy: {
        schema_version: 1,
        mode: "direct",
        submitted_input_revision: 0
      }
    });
    expect(store.state!.document).toEqual(doc);
    store.state!.operations.push({
      id: "external-1",
      outcome: { status: "unknown" },
      input_revision: 0,
      capability: "image.generate",
      resource_versions: [],
      estimated_cost: { kind: "unknown" },
      provider_id: "provider",
      authorization: { input_revision: 0, approved_plan_revision: null, max_calls: 10, max_cost_microunits: 100 },
      dispatched_at: clock.now().toISOString(),
      stage: "brief",
      document_revision: 0,
      input_digest: "a".repeat(64),
      status: "unknown",
      created_at: clock.now().toISOString(),
      updated_at: clock.now().toISOString()
    });
    await expect(service.setPolicy({
      ...command(1, "policy2"),
      execution_policy: {
        schema_version: 1,
        mode: "interactive"
      }
    })).rejects.toMatchObject({
      code: "ACTIVE_OPERATION"
    });
    await expect(service.edit({
      ...caption(0),
      expected_revision: 1
    })).rejects.toMatchObject({
      code: "ACTIVE_OPERATION"
    });
  });
  it("accepts whole document proposals into history but preserves immutable artifacts and locks", async () => {
    const { service } = await setup();
    const doc = (await service.get(id))!.document;
    const proposal = videoCreationDocumentSchema.parse({
      ...doc,
      revision: 1,
      shots: [...requireVideoCreationDocument(doc).shots, {
          id: "shot_4",
          intent: "New",
          duration_frames: 1,
          candidates: [],
          locked: {
            visual: false,
            duration: false,
            caption: false
          }
        }],
      artifacts: [...doc.artifacts, {
          id: "script",
          revision: 0,
          kind: "text",
          content: "New",
          digest: "b".repeat(64),
          dependencies: []
        }]
    });
    await service.reviseDocument({
      ...command(0, "proposal"),
      document: proposal
    });
    await service.undo(command(1, "undo"));
    await service.redo(command(2, "redo"));
    expect(requireVideoCreationDocument((await service.get(id))?.document).shots).toHaveLength(4);
    const bad = videoCreationDocumentSchema.parse({
      ...proposal,
      revision: 4
    });
    bad.artifacts[0]!.dependencies = [{
        id: "script",
        revision: 0
      }];
    await expect(service.reviseDocument({
      ...command(3, "replace"),
      document: bad
    })).rejects.toMatchObject({
      code: "INVALID_STATE"
    });
    await service.edit({
      ...command(3, "lock"),
      edit: {
        type: "set_lock",
        expected_revision: 3,
        shot_id: "shot_4",
        field: "caption",
        locked: true
      }
    });
    const locked = (await service.get(id))!.document;
    for (const mutation of [{
        ...locked,
        revision: 5,
        shots: requireVideoCreationDocument(locked).shots.filter(s => s.id !== "shot_4")
      }, {
        ...locked,
        revision: 5,
        shots: requireVideoCreationDocument(locked).shots.map(s => s.id === "shot_4" ? {
          ...s,
          caption: "Bypass"
        } : s)
      }]) {
      await expect(service.reviseDocument({
        ...command(4, "bad-lock"),
        document: mutation
      })).rejects.toMatchObject({
        code: "INVALID_STATE"
      });
    }
    expect((await service.get(id))?.revision).toBe(4);
  });
});
it("whole document proposals cannot discard locked visual candidates", async () => {
  const { service } = await setup();
  await service.edit({
    ...command(0, "lock-visual"),
    edit: {
      type: "set_lock",
      expected_revision: 0,
      shot_id: "shot_1",
      field: "visual",
      locked: true
    }
  });
  const doc = (await service.get(id))!.document;
  const proposed = {
    ...doc,
    revision: 2,
    shots: requireVideoCreationDocument(doc).shots.map(s => s.id === "shot_1" ? {
      ...s,
      candidates: [s.selected_visual!]
    } : s)
  };
  await expect(service.reviseDocument({
    ...command(1, "proposal"),
    document: proposed
  })).rejects.toMatchObject({
    code: "INVALID_STATE"
  });
  expect((await service.get(id))?.document).toEqual(doc);
});
it("validates strict inputs, work identity and review references without writes", async () => {
  const { service } = await setup();
  const before = await service.get(id);
  await expect(service.reviseDocument({
    ...command(0, "wrong-work"),
    document: {
      ...before!.document,
      id: "other",
      revision: 1
    }
  })).rejects.toMatchObject({
    code: "INVALID_STATE"
  });
  await expect(service.submitReview({
    ...command(0, "bad-ref"),
    stage: "brief",
    document_revision: 0,
    artifacts: [{
        id: "absent",
        revision: 0
      }],
    summary: "Ready"
  })).rejects.toMatchObject({
    code: "REVIEW_CONFLICT"
  });
  await expect(service.edit({
    ...caption(0),
    actor: "model"
  } as unknown as Parameters<CreationSessionService["edit"]>[0])).rejects.toMatchObject({
    code: "INVALID_STATE"
  });
  expect(await service.get(id)).toEqual(before);
});
it("switching a pending interactive gate to direct continues without inventing confirmation", async () => {
  const { service } = await setup();
  await service.submitReview({
    ...command(0, "review"),
    stage: "brief",
    document_revision: 0,
    artifacts: [],
    summary: "Ready"
  });
  await service.setPolicy({
    ...command(1, "switch"),
    execution_policy: {
      schema_version: 1,
      mode: "direct",
      submitted_input_revision: 0
    }
  });
  const state = await service.get(id);
  expect(state?.session.current_stage).toBe("research");
  expect(state?.session.pending_review).toBeUndefined();
  expect(state?.session.confirmations).toEqual([]);
});
it("an unapproved plan policy cannot be bypassed by confirming a retained stage review", async () => {
  const { service } = await setup();
  await service.submitReview({
    ...command(0, "review"),
    stage: "brief",
    document_revision: 0,
    artifacts: [],
    summary: "Ready"
  });
  await service.setPolicy({
    ...command(1, "switch"),
    execution_policy: {
      schema_version: 1,
      mode: "plan_review",
      approved_plan_revision: null
    }
  });
  await expect(service.confirmReview({
    ...command(2, "confirm"),
    stage: "brief",
    document_revision: 0
  })).rejects.toMatchObject({
    code: "REVIEW_CONFLICT"
  });
});
it.each(["direct", "interactive"] as const)("completes final stage under %s policy, preserves no-ops and reopens edited work", async (mode) => {
  const { service, store } = await setup(mode === "direct" ? {
    schema_version: 1,
    mode: "direct",
    submitted_input_revision: 0
  } : undefined);
  store.state!.session.current_stage = "final";
  const submitted = await service.submitReview({
    ...command(0, "final-review"),
    stage: "final",
    document_revision: 0,
    artifacts: [],
    summary: "Final"
  });
  expect(submitted.phase).toBe(mode === "direct" ? "completed" : "awaiting_review");
  if (mode === "interactive")
    await service.confirmReview({
      ...command(1, "confirm-final"),
      stage: "final",
      document_revision: 0
    });
  let state = (await service.get(id))!;
  expect(state.session.phase).toBe("completed");
  const noOp = await service.edit({
    ...command(state.revision, "no-op"),
    edit: {
      type: "set_lock",
      expected_revision: 0,
      shot_id: "shot_1",
      field: "visual",
      locked: false
    }
  });
  expect(noOp.phase).toBe("completed");
  state = (await service.get(id))!;
  const changed = await service.edit({
    ...caption(0),
    expected_revision: state.revision
  });
  expect(changed.phase).toBe("working");
  expect((await service.get(id))?.session.phase).toBe("working");
});
it("only consumes pending review when a switched interactive interval authorizes it", async () => {
  const { service, store } = await setup();
  store.state!.session.current_stage = "script";
  await service.submitReview({
    ...command(0, "review"),
    stage: "script",
    document_revision: 0,
    artifacts: [],
    summary: "Script"
  });
  const retained = await service.setPolicy({
    ...command(1, "too-short"),
    execution_policy: {
      schema_version: 1,
      mode: "interactive",
      auto_advance_through: "research"
    }
  });
  expect(retained.phase).toBe("awaiting_review");
  expect(retained.pending_review).toBeDefined();
  const advanced = await service.setPolicy({
    ...command(2, "authorized"),
    execution_policy: {
      schema_version: 1,
      mode: "interactive",
      auto_advance_through: "script"
    }
  });
  expect(advanced.phase).toBe("working");
  expect(advanced.current_stage).toBe("storyboard");
  expect((await service.get(id))?.session.confirmations).toEqual([]);
});
it.each(["direct", "interactive"] as const)("rejects fresh final review after %s completion but preserves replay and edited review", async (mode) => {
  const { service, store } = await setup(mode === "direct" ? {
    schema_version: 1,
    mode: "direct",
    submitted_input_revision: 0
  } : undefined);
  store.state!.session.current_stage = "final";
  const finalReview = {
    ...command(0, "final-review"),
    stage: "final" as const,
    document_revision: 0,
    artifacts: [],
    summary: "Final"
  };
  const originalReceipt = await service.submitReview(finalReview);
  if (mode === "interactive") {
    await service.confirmReview({
      ...command(1, "confirm-final"),
      stage: "final",
      document_revision: 0
    });
  }
  const completed = (await service.get(id))!;
  expect(completed.session.phase).toBe("completed");
  expect(await service.submitReview(finalReview)).toEqual(originalReceipt);
  await expect(service.submitReview({
    ...finalReview,
    ...command(completed.revision, "fresh-final-review")
  })).rejects.toMatchObject({ code: "REVIEW_CONFLICT" });
  expect(await service.get(id)).toEqual(completed);

  const edited = await service.edit({
    ...caption(0),
    expected_revision: completed.revision
  });
  expect(edited.phase).toBe("working");
  const nextReview = await service.submitReview({
    ...finalReview,
    ...command(edited.revision, "edited-final-review"),
    document_revision: edited.document_revision
  });
  expect(nextReview.phase).toBe(mode === "direct" ? "completed" : "awaiting_review");
  expect(nextReview.document_revision).toBe(1);
});

function soundTrack(trackId: string, locked = false): CreationAudioTrack {
  return {
    id: trackId, role: "source", locked,
    clips: [{
      id: `${trackId}-clip`, artifact: { id: "local_video", revision: 0 },
      start_frame: 20, duration_frames: 180, source_in_frame: 50, gain: 0.5,
    }],
  };
}

async function setupSound() {
  const store = new MemoryStore();
  const service = new CreationSessionService({ store, clock });
  const input = createInput();
  input.document.audio_tracks = [soundTrack("source", true), soundTrack("music")];
  await service.create(input);
  return service;
}

describe("creation proposals preserve locked sound", () => {
  it.each([
    ["removed track", (doc: VideoCreationDocumentV2) => { doc.audio_tracks.shift(); }],
    ["implicit unlock", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.locked = false; }],
    ["gain", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.gain = 0; }],
    ["source trim", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.source_in_frame = 60; }],
    ["sequence time", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.start_frame = 30; }],
    ["role", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.role = "music"; }],
    ["clip identity", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.id = "replacement"; }],
    ["different artifact revision", (doc: VideoCreationDocumentV2) => {
      doc.artifacts.push({ ...doc.artifacts[2]!, revision: 1 });
      doc.audio_tracks[0]!.clips[0]!.artifact.revision = 1;
    }],
    ["mixing order", (doc: VideoCreationDocumentV2) => { doc.audio_tracks.reverse(); }],
    ["frame clock", (doc: VideoCreationDocumentV2) => { doc.brief.output.fps.numerator = 24; }],
  ] as const)("rejects a whole-work proposal changing %s atomically", async (_name, change) => {
    const service = await setupSound();
    const before = (await service.get(id))!;
    const document = structuredClone(before.document);
    document.revision++;
    change(requireVideoCreationDocument(document));
    expect(videoCreationDocumentSchema.safeParse(document).success).toBe(true);
    await expect(service.reviseDocument({
      ...command(0, "replace-sound"), document,
    })).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await service.get(id)).toEqual(before);
  });

  it("allows unrelated visuals and new audio while retaining locked track content and relative order", async () => {
    const service = await setupSound();
    const before = (await service.get(id))!.document;
    const document = structuredClone(before);
    document.revision = 1;
    requireVideoCreationDocument(document).shots[0]!.caption = "Revised visual caption";
    requireVideoCreationDocument(document).audio_tracks.splice(1, 0, { ...soundTrack("effect"), role: "effect" });
    await service.reviseDocument({ ...command(0, "new-caption"), document });
    const after = (await service.get(id))!.document;
    expect(requireVideoCreationDocument(after).audio_tracks[0]).toEqual(requireVideoCreationDocument(before).audio_tracks[0]);
    expect(requireVideoCreationDocument(after).audio_tracks.map(track => track.id)).toEqual(["source", "effect", "music"]);
    expect(requireVideoCreationDocument(after).shots[0]!.caption).toBe("Revised visual caption");
  });

  it("permits sound changes after a separate explicit unlock", async () => {
    const service = await setupSound();
    await service.edit({
      ...command(0, "unlock-sound"),
      edit: { type: "set_audio_lock", expected_revision: 0, track_id: "source", locked: false },
    });
    const document = (await service.get(id))!.document;
    document.revision = 2;
    requireVideoCreationDocument(document).audio_tracks[0]!.clips[0]!.gain = 0.25;
    await service.reviseDocument({ ...command(1, "lower-sound"), document });
    expect(requireVideoCreationDocument((await service.get(id))!.document).audio_tracks[0]).toMatchObject({
      locked: false, clips: [{ gain: 0.25 }],
    });
  });

  it("allows equivalent frame rates and deletion of an unlocked track", async () => {
    const service = await setupSound();
    const document = (await service.get(id))!.document;
    document.revision = 1;
    requireVideoCreationDocument(document).brief.output.fps = { numerator: 60, denominator: 2 };
    requireVideoCreationDocument(document).audio_tracks.pop();
    await service.reviseDocument({ ...command(0, "remove-music"), document });
    expect(requireVideoCreationDocument((await service.get(id))!.document).audio_tracks.map(track => track.id)).toEqual(["source"]);
  });
});
it.each(["revise_document", "submit_review"] as const)("checks owner admission before committing %s and preserves idempotent receipts", async kind => {
  const { service } = await setup();
  const document = (await service.get(id))!.document; document.revision = 1;
  const commit = (admission: () => Promise<void>) => kind === "revise_document"
    ? service.reviseDocument({ ...command(0, "owner-admission"), document }, admission)
    : service.submitReview({ ...command(0, "owner-admission"), stage: "brief", document_revision: 0, artifacts: [], summary: "ready" }, admission);
  await expect(commit(async () => { throw Error("intent_superseded"); })).rejects.toThrow("intent_superseded");
  expect((await service.get(id))!.receipts).toEqual([]);
  const receipt = await commit(async () => {});
  expect(await commit(async () => { throw Error("must not re-admit committed receipt"); })).toEqual(receipt);
});
it("adopts only the succeeded operation's exact document version and artifact refs without manufacturing reviews", async () => {
  const {service,store}=await setup({schema_version:1,mode:"direct",submitted_input_revision:0});
  expect(service).toHaveProperty("adoptCompletedDocument");
  const state=(await store.get())!;
  const ref=creationFixture().artifacts[0]!.content;
  state.operations.push({id:"pipeline_1",stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),capability:"standard",resource_versions:state.document.resource_bindings,estimated_cost:{kind:"known",microunits:20},provider_id:"kernel",authorization:{input_revision:0,approved_plan_revision:null,max_calls:1,max_cost_microunits:100},status:"succeeded",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),dispatched_at:clock.now().toISOString(),outcome:{status:"succeeded",artifacts:[ref as never]}});
  state.revision++; await store.save(state,0);
  const document=creationFixture();document.revision=1;
  const request={...command(1,"adopt_1"),pipeline_operation_id:"pipeline_1",document};
  await expect(service.adoptCompletedDocument({...request,pipeline_operation_id:"wrong"})).rejects.toMatchObject({code:"INVALID_STATE"});
  const wrongRef=structuredClone(document);const media=wrongRef.artifacts[0]!;if(typeof media.content!=="string")media.content={...media.content,id:`art_${"z".repeat(26)}`} as typeof media.content;
  await expect(service.adoptCompletedDocument({...request,document:wrongRef})).rejects.toMatchObject({code:"INVALID_STATE"});
  await expect(service.adoptCompletedDocument({...request,document:{...document,revision:2}})).rejects.toMatchObject({code:"INVALID_STATE"});
  await service.adoptCompletedDocument(request);
  await service.adoptCompletedDocument(request);
  const adopted=(await service.get(id))!;
  expect(adopted.session).toMatchObject({phase:"completed",current_stage:"final",confirmations:[]});
  expect(adopted.receipts).toHaveLength(1);
  expect(adopted.document.artifacts).toEqual(document.artifacts);
});

async function deferredCompletion(mode:"direct"|"interactive"){
 const {service,store}=await setup(mode==="direct"?{schema_version:1,mode,submitted_input_revision:0}:{schema_version:1,mode}),state=(await store.get())!,document=creationFixture();document.revision=1;
 state.operations.push({id:"pipeline_review",stage:"brief",document_revision:0,input_revision:0,input_digest:"a".repeat(64),capability:"standard",resource_versions:state.document.resource_bindings,estimated_cost:{kind:"known",microunits:0},provider_id:"kernel",authorization:{input_revision:0,approved_plan_revision:null,max_calls:10,max_cost_microunits:0,cost_policy:{kind:"unknown_allowed"}},status:"succeeded",created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),dispatched_at:clock.now().toISOString(),outcome:{status:"succeeded",artifacts:[document.artifacts[0]!.content as never]}});state.revision++;await store.save(state,0);
 const request={...command(1,"adopt_deferred"),pipeline_operation_id:"pipeline_review",document,defer_completion:true};await service.adoptCompletedDocument(request);await service.adoptCompletedDocument(request);
 return{service,document};
}
it.each(["direct","interactive"] as const)("defers %s final adoption only for the native continuity follow-up and preserves its original review policy",async mode=>{
 const {service,document}=await deferredCompletion(mode);
 const adopted=(await service.get(id))!;expect(adopted.session).toMatchObject({phase:"working",current_stage:"final",confirmations:[]});expect(adopted.session.pending_review).toBeUndefined();expect(adopted.document).toEqual(document);expect(adopted.pending_continuity_analysis).toEqual({pipeline_operation_id:"pipeline_review",document_revision:1});
 await expect(service.submitReview({...command(adopted.revision,"wrong_revision"),stage:"final",document_revision:0,artifacts:[],summary:"Attempt complete"})).rejects.toMatchObject({code:"REVIEW_CONFLICT"});expect((await service.get(id))!.pending_continuity_analysis).toEqual(adopted.pending_continuity_analysis);
 await service.submitReview({...command(adopted.revision,"analysis_followup_complete"),stage:"final",document_revision:1,artifacts:[{id:document.artifacts[0]!.id,revision:0}],summary:"Bounded continuity review completed or explicitly unavailable"});
 const complete=(await service.get(id))!;expect(complete.pending_continuity_analysis).toBeUndefined();expect(complete.session.phase).toBe(mode==="direct"?"completed":"awaiting_review");expect(complete.session.pending_review?.stage).toBe(mode==="direct"?undefined:"final");
});

it.each(["document","execution"] as const)("clears an old pending continuity follow-up when a new %s supersedes its exact output",async kind=>{
 const {service,document}=await deferredCompletion("direct"),state=(await service.get(id))!,next={...document,revision:2};
 if(kind==="document")await service.reviseDocument({...command(state.revision,"replace_reviewed_output"),document:next});
 else await service.beginExecution({...command(state.revision,"next_production"),document_revision:1,pipeline_operation_id:"next_production_pipeline"});
 expect((await service.get(id))!.pending_continuity_analysis).toBeUndefined();
});

async function setupComposition() {
  const store = new MemoryStore();
  const service = new CreationSessionService({ store, clock });
  const input = createInput();
  const shot = input.document.shots[0]!;
  shot.caption = "一素：中文与 <&> 🎬";
  shot.caption_timing = { start_frame: 10, duration_frames: 100 };
  shot.visual_requirement = { motion: "required", description: "慢慢推进" };
  shot.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.5, center_y: 0.5, zoom: 2 } };
  shot.locked.visual = true; shot.locked.caption = true;
  input.document.timeline.transitions = [{ id: "fade", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 5 }];
  input.document.audio_tracks = [soundTrack("voice"), { ...soundTrack("music", true), role: "music", ducking: { source_track_ids: ["voice"], ranges: [{ start_frame: 20, duration_frames: 180 }], gain: 0.25, attack_frames: 5, release_frames: 5 } }];
  input.document.audio_tracks[1]!.clips[0]!.gain_envelope = [{ frame: 0, gain: 0.25 }, { frame: 180, gain: 1 }];
  await service.create(input);
  return service;
}

it.each([
  ["motion", (doc: VideoCreationDocumentV2) => { if (doc.shots[0]!.visual_motion?.kind === "image_pan_zoom") doc.shots[0]!.visual_motion.to.zoom = 3; }],
  ["requirement", (doc: VideoCreationDocumentV2) => { doc.shots[0]!.visual_requirement!.motion = "optional"; }],
  ["caption timing", (doc: VideoCreationDocumentV2) => { doc.shots[0]!.caption_timing!.start_frame = 20; }],
  ["visual source trim", (doc: VideoCreationDocumentV2) => { doc.timeline.clips[0]!.source_in_frame = 5; }],
  ["transition", (doc: VideoCreationDocumentV2) => { doc.timeline.transitions![0]!.duration_frames = 7; }],
  ["audio envelope", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[1]!.clips[0]!.gain_envelope![0]!.gain = 0.5; }],
  ["audio fade", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[1]!.clips[0]!.fade_in_frames = 5; }],
  ["dialogue trigger gain", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.gain = 0; }],
  ["dialogue trigger timing", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.start_frame = 30; }],
  ["dialogue trigger trim", (doc: VideoCreationDocumentV2) => { doc.audio_tracks[0]!.clips[0]!.source_in_frame = 10; }],
] as const)("whole-work proposals protect composition %s atomically", async (_name, mutate) => {
  const service = await setupComposition(); const before = (await service.get(id))!;
  const document = structuredClone(before.document); document.revision++;
  mutate(requireVideoCreationDocument(document));
  expect(videoCreationDocumentSchema.safeParse(document).success).toBe(true);
  await expect(service.reviseDocument({ ...command(0, "composition-proposal"), document })).rejects.toMatchObject({ code: "INVALID_STATE" });
  expect(await service.get(id)).toEqual(before);
});

it("returns dependency identities through the application edit boundary", async () => {
  const service = await setupComposition();
  await expect(service.edit({ ...command(0, "reorder"), edit: { type: "reorder_shots", expected_revision: 0, shot_ids: ["shot_2", "shot_1", "shot_3"] } })).rejects.toMatchObject({ code: "INVALID_STATE", affected_ids: ["fade"] });
});

it("rejects redistributing locked visual source ranges even when the shot duration stays fixed", async () => {
  const service = new CreationSessionService({ store: new MemoryStore(), clock });
  const input = createInput();
  input.document.shots[2]!.locked = { visual: true, duration: true, caption: false };
  const first = input.document.timeline.clips[2]!;
  first.duration_frames = 100;
  input.document.timeline.clips.push({ ...first, id: "clip_4", start_frame: 500, source_in_frame: 100 });
  await service.create(input);
  const before = (await service.get(id))!;
  const document = structuredClone(before.document);
  document.revision++;
  requireVideoCreationDocument(document).timeline.clips[2]!.duration_frames = 50;
  requireVideoCreationDocument(document).timeline.clips[3]!.duration_frames = 150;
  requireVideoCreationDocument(document).timeline.clips[3]!.start_frame = 450;

  expect(videoCreationDocumentSchema.safeParse(document).success).toBe(true);
  await expect(service.reviseDocument({ ...command(0, "retrim-locked-visual"), document }))
    .rejects.toMatchObject({ code: "INVALID_STATE", affected_ids: ["shot_3"] });
  expect(await service.get(id)).toEqual(before);
});

it("records a precision cut as one undoable edit and reuses its receipt without moving the cut twice",async()=>{
 const {service}=await setup();
 const request={...command(0,"precision"),edit:{type:"roll_visual_cut" as const,expected_revision:0,
   left_clip_id:"clip_1",right_clip_id:"clip_2",delta_frames:9}};
 const original=requireVideoCreationDocument((await service.get(id))!.document);
 const receipt=await service.edit(request);
 expect(await service.edit(request)).toEqual(receipt);
 const changed=requireVideoCreationDocument((await service.get(id))!.document);
 expect(changed.timeline.clips[1]!.start_frame).toBe(209);
 expect(changed.revision).toBe(1);
 await service.undo(command(1,"undo"));
 expect((await service.get(id))?.document).toEqual({...original,revision:2});
 await service.redo(command(2,"redo"));
 expect((await service.get(id))?.document).toEqual({...changed,revision:3});
});
