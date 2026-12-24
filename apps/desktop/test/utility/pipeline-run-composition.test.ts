import { rm, mkdir, realpath, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { FsArtifactStore, FsTaskStore, FsTaskWorkspaceStore, FsCheckpointStore, TaskResourceStore, FilePipelineRunCompositionStore } from "@onepix/persistence";
import { shortDramaSourceInventoryItemSchema } from "@onepix/pipelines/composition-sources";
import type { FullPipelineCompositionRequest } from "@onepix/pipelines";
import * as host from "../../src/utility/composition/host.js";
import { compositionDigest, verifiedCompositionBytes } from "../../src/utility/media/creation-composition-authority.js";
import { harness, imagePlan, imageBytes, taskId } from "../../../../packages/media/test/composition-fixture.js";
import { FfmpegMediaExecutor } from "@onepix/media/node";

it.each(["authority-refused", "owner-refused", "workspace-refused", "cancelled"] as const)("reads independent original proofs together and settles all reads before %s without effects", async refusal => {
  const h = await harness();
  const observers: { mockRestore(): void }[] = [];
  const releases: (() => void)[] = [];
  let result: Promise<{ error: unknown }> | undefined;
  try {
    const clock = { now: () => new Date("2026-09-12T00:00:00Z") }, tasksRoot = join(h.root, "tasks");
    const artifacts = new FsArtifactStore(tasksRoot, clock), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "原始依据", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: "standard", pipeline_version: "1.0.0", origin: { kind: "creation" as const, operation_id: `direct_${"a".repeat(40)}`, task_session_id: `task_session_${"a".repeat(26)}` }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
    const started = new Set<string>();
    const gate = () => new Promise<void>(resolve => releases.push(resolve));
    const ownerGate = gate(), workspaceGate = gate(), authorityGate = gate();
    const refused = Error(`original_${refusal}`), controller = new AbortController();
    const originalWorkspace = workspaces.load.bind(workspaces);
    const workspace = await originalWorkspace(taskId);
    if (refusal === "workspace-refused") await rm(join(tasksRoot, taskId), { recursive: true });
    observers.push(vi.spyOn(FilePipelineRunCompositionStore.prototype, "get").mockImplementation(async () => {
      started.add("owner"); await ownerGate;
      if (refusal === "owner-refused") throw refused;
      return undefined;
    }));
    observers.push(vi.spyOn(workspaces, "load").mockImplementation(async id => {
      started.add("workspace"); await workspaceGate; return refusal === "workspace-refused" ? workspace : originalWorkspace(id);
    }));
    const resolveProducerOwner = vi.fn(async () => {
      started.add("authority"); await authorityGate;
      if (refusal === "owner-refused") throw Error("original_competing_authority_refusal");
      if (refusal === "authority-refused") throw refused;
      throw Error("original_authority_refusal_after_cancellation");
    });
    const admit = vi.spyOn(FilePipelineRunCompositionStore.prototype, "admit"), put = vi.spyOn(artifacts, "put"), checkpoint = vi.spyOn(checkpoints, "load"), execute = vi.spyOn(FfmpegMediaExecutor.prototype, "execute");
    observers.push(admit, put, checkpoint, execute);
    const port = new host.DesktopPipelineRunCompositionPort({ root: join(h.root, "owners"), tasksRoot, utilityRoot: h.root, runtime: h.runtime, artifacts, workspaces, checkpoints, resources: new TaskResourceStore(tasksRoot), tasks: { loadRun: async () => run }, creationAuthority: { resolveProducerOwner } });
    let settled = false;
    result = port.compose({ task_id: taskId, pipeline_id: "standard", context: { task_id: taskId, input: {} }, document: imagePlan([imageBytes([80, 120, 30])]).document }, controller.signal)
      .then(() => ({ error: undefined }), error => ({ error }))
      .then(value => { settled = true; return value; });
    await vi.waitFor(() => expect([...started].sort()).toEqual(["authority", "owner", "workspace"]), { timeout: 1000, interval: 10 });
    if (refusal === "workspace-refused") { releases[0]!(); releases[2]!(); await new Promise(resolve => setTimeout(resolve, 50)); }
    else if (refusal === "cancelled") controller.abort(refused);
    else releases[refusal === "owner-refused" ? 0 : 2]!();
    await Promise.resolve(); await Promise.resolve();
    expect(settled).toBe(false);
    releases.forEach(release => release());
    if (refusal === "workspace-refused") expect((await result).error).toMatchObject({ code: "ENOENT" });
    else expect((await result).error).toBe(refused);
    expect(resolveProducerOwner).toHaveBeenCalledExactlyOnceWith(run.origin.operation_id, controller.signal, false);
    for (const effect of [admit, put, checkpoint, execute]) expect(effect).not.toHaveBeenCalled();
  } finally {
    releases.forEach(release => release());
    await result;
    observers.forEach(observer => observer.mockRestore());
    await rm(h.root, { recursive: true, force: true });
  }
});

it.each([{ styled: false, lostResponse: false, reusedSpeech: false, dialogue:false }, { styled: true, lostResponse: false, reusedSpeech: false, dialogue:false }, { styled:true,lostResponse:false,reusedSpeech:false,dialogue:true }, { styled: false, lostResponse: true, reusedSpeech: false,dialogue:false }, { styled: false, lostResponse: false, reusedSpeech: true,dialogue:false }, { styled: true, lostResponse: false, reusedSpeech: false, dialogue: false, shortDrama: true }])("composes exact same-task sources with styled=$styled reusedSpeech=$reusedSpeech dialogue=$dialogue shortDrama=$shortDrama and reads terminal evidence after checkpoint cleanup", async ({ styled, lostResponse, reusedSpeech, dialogue, shortDrama }) => {
  expect(host).toHaveProperty("DesktopPipelineRunCompositionPort");
  const pipelineId = shortDrama ? "short-drama" : "standard";
  const h = await harness();
  try {
    const clock = { now: () => new Date("2026-09-12T00:00:00Z") }, tasksRoot = join(h.root, "tasks"), root = join(h.root, "owners");
    const artifacts = new FsArtifactStore(tasksRoot, clock), tasks = new FsTaskStore(tasksRoot), workspaces = new FsTaskWorkspaceStore(tasksRoot), checkpoints = new FsCheckpointStore(tasksRoot), resources = new TaskResourceStore(tasksRoot);
    await workspaces.create({ schema_version: 1, task_id: taskId, display_title: "真实单任务", output_policy: "global", created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() });
    const run = { schema_version: 1 as const, task_id: taskId, pipeline_id: pipelineId, pipeline_version: "1.0.0", origin: dialogue?{kind:"creation" as const,operation_id:"original_creation",task_session_id:`task_session_${"c".repeat(26)}`}:{ kind: "standalone" as const }, provider_invocation_scope: "direct" as const, status: "running" as const, created_at: clock.now().toISOString(), updated_at: clock.now().toISOString() };
    await tasks.saveRun(run); await tasks.saveMetadata(taskId, { task_id: taskId, status: "running", created_at: run.created_at, input: { text: "original" } });
    const bytes = imageBytes([80, 120, 30]), plan = imagePlan([bytes]); plan.document.resource_bindings = [];
    const styles = new FileResourceOwnerRepository({ root, kind: "style", body: styleProfileBodySchema, isSystemId: () => false });
    if (styled) {
      const content = styleSource(), ref = content.metadata.ref;
      const context = { actor: "system" as const, task_scope: { kind: "global" as const }, allow_global: true, timestamp: clock.now().toISOString(), operation_id: "resource_operation_pipeline_style" };
      const command: ResourceOwnerCommit<typeof content.body> = { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "ready", ref, issues: [] } } } }, default_changes: [] };
      expect((await styles.commit({ ...context, command_digest: resourceOwnerCommandDigest(command, context) }, command)).status).toBe("ok");
      plan.document.shots[0]!.caption = "光影之间，看见故事。"; // Explicit cue retains the measured-plane security regression.
      plan.document.brief.title = "山河 · 一素"; plan.document.brief.output.width = 1080; plan.document.brief.output.height = 1920; plan.document.resource_bindings = [{ ref }];
    }
    const repositoryRoot = new URL("../../../..", import.meta.url).pathname;
    await mkdir(join(h.root, "managed")); const managed = await realpath(join(h.root, "managed"));
    let renders = 0;
    const styleScenes = new PipelineRunStyleScenes({ styles, artifacts, resources, attempts: new FileStyleRenderAttemptStore(root), publisher: new StylePlanePublisher(managed), fonts: new StyleFontLoader({ packagedRoot: join(repositoryRoot, "resources"), files: new FileResourceAttachmentStore({ root, isSystemId: () => false }) }),
      render: new TemplateRenderService({ bundleLoader: new ImmutableTemplateBundleLoader(managed), ids: { nextRenderRequestId: () => `render_${String(++renders).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(renders).padStart(26, "0")}` }, bridge: { render: async payload => {
        const fixtureRoot = join(repositoryRoot, "packages/media/test/fixtures/composition-style");
        const captures = JSON.parse(await readFile(join(fixtureRoot, "representative-captures.json"), "utf8")) as { captures: { file: string; original_capture: { text_measurements: unknown[]; host: { png_sha256: string } } }[] };
        const fixture = captures.captures.find(capture => capture.file === `representative-${payload.request.measure_text?.[0]}.png`)!;
        const png = new Uint8Array(await readFile(join(fixtureRoot, fixture.file)));
        return { schema_version: 1, task_id: payload.request.task_id, correlation_id: payload.request.correlation_id, width: 1080, height: 1920, has_alpha: true, png: png.buffer, png_sha256: fixture.original_capture.host.png_sha256, text_measurements: renderTextMeasurementsSchema.parse(fixture.original_capture.text_measurements), diagnostics: [], render_duration_ms: 30 };
      } } }),
    });
    const record = await artifacts.put({ task_id: taskId, path: "original/source.png", kind: "image", bytes });
    const selectedModel = (model_id: string) => ({ provider_id: "fixture", profile_id: `provider_profile_${"a".repeat(26)}`, model_id });
    const context = { task_id: taskId, input: { text: "original", text_selection: selectedModel("text"), analysis_selection: selectedModel("analysis"), animation: { selection: selectedModel("animation") }, authoring: { shots: [{ selection: selectedModel("shot") }] } }, provider_snapshot: { provider_snapshot_id: `provider_snapshot_${"a".repeat(64)}`, provider_snapshot_sha256: "a".repeat(64) }, inventory: [{ artifact: plan.sources[0]!.artifact, frame_index: 0, operation: "visual", path: record.path, size_bytes: record.size }] };
    if (reusedSpeech) {
      const generated = await h.run(["-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "0.1", "-c:a", "pcm_s16le"], "wav");
      const speechRecord = await artifacts.put({ task_id: taskId, path: "speech/shared.wav", kind: "audio", bytes: generated.bytes });
      const speech = { artifact: { ...plan.sources[0]!.artifact, id: `art_${speechRecord.sha256.slice(0, 26)}`, kind: "audio" as const, digest: speechRecord.sha256 },
        frame_index: 0, operation: "speech", path: speechRecord.path, size_bytes: speechRecord.size };
      context.inventory = [speech, ...context.inventory, { ...structuredClone(speech), frame_index: 1 }];
    }
    if(styled){
      const {buildResolvedStylePlan,applyResolvedStylePlan}=await import("@onepix/application"),source=styleSource();
      const resolved_style_plan=buildResolvedStylePlan({task_id:taskId,request_digest:compositionDigest({schema_version:1,pipeline_id:pipelineId,pipeline_version:"1.0.0",input:context.input}),scope:{kind:"global"},root:source.metadata.ref,selection:{schema_version:1,preset:{...source.metadata.ref,kind:"style"}},neutral:source.metadata.ref,sources:[source],shots:plan.document.shots.map(shot=>({id:shot.id,kind:"image",existing:true,locked:false}))},compositionDigest);
      plan.document=applyResolvedStylePlan(plan.document,resolved_style_plan);Object.assign(context,{resolved_style_plan});
    }
    if(dialogue){
      const {shotPerformanceSchema}=await import("@onepix/domain"),shot=plan.document.shots[0]!;shot.performance=shotPerformanceSchema.parse({schema_version:2,shot_id:shot.id,layout:{id:"room",revision:0,digest:"a".repeat(64)},visible_instance_ids:[],dialogue_cues:["A1","B2","A3"].map(utterance_id=>({utterance_id,delivery:"off_screen"})),speaker_targets:[],views:[],start_states:[],end_states:[],action:"",gaze:"",axis_id:"axis"});
      const caption=shot.caption!;delete shot.caption;shot.dialogue_captions={schema_version:1,cues:["A1","B2","A3"].map((utterance_id,i)=>({utterance_id,text:caption,start_frame:i*10,duration_frames:10,text_source:"screenplay",timing_source:"clock"}))};
    }
    const dramaInventory = shortDrama ? [shortDramaSourceInventoryItemSchema.parse({
      ...context.inventory[0], generation_receipt: await resources.putJson(taskId, { kind: "original-short-drama-visual" }),
    })] : undefined;
    const compositionContext = dramaInventory ? { ...context, inventory: dramaInventory } : context;
    const checkpoint = pipelineCheckpointSchema.parse({ schema_version: 1, task_id: taskId, pipeline_id: pipelineId, pipeline_version: "1.0.0", request_sha256: compositionDigest({ schema_version: 1, pipeline_id: pipelineId, pipeline_version: "1.0.0", input: context.input }), completed_stage: "produce_assets", next_stage: "post_production", context: compositionContext, updated_at: clock.now().toISOString(), external_task_refs: {} });
    await checkpoints.save(checkpoint);
    let writes = 0, sourceReads = 0, firstProbeSourceReads: number | undefined;
    const originalRequest={schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:context.input};
    const creationAuthority={resolveProducerOwner:async()=>({parent:{operation_id:"original_creation",task_session_id:`task_session_${"c".repeat(26)}`,identity_digest:"a".repeat(64),input_digest:compositionDigest(originalRequest),source:{kind:"direct"},request:originalRequest,resources:[]}} as never)};
    const options = { ...(dialogue?{creationAuthority}:{}), ...(dramaInventory ? {
      dramaFinal: { read: async () => ({ document: plan.document, inventory: dramaInventory }) },
    } : {}), styleScenes, root, tasksRoot, utilityRoot: h.root, tasks, workspaces, checkpoints, resources, runtime: h.runtime, artifacts: {
      get: async (...args: Parameters<typeof artifacts.get>) => { if (args[1] === record.path) sourceReads++; return artifacts.get(...args); },
      getVerified: async (expected: Parameters<typeof artifacts.getVerified>[0]) => { if (expected.path === record.path) sourceReads++; return artifacts.getVerified(expected); },
      list: artifacts.list.bind(artifacts), put: async (request: Parameters<typeof artifacts.put>[0]) => { writes++; const value = await artifacts.put(request); if (lostResponse && writes === 1) throw Error("original_publication_response_lost"); return value; },
    } };
    const request: FullPipelineCompositionRequest = { task_id: taskId, pipeline_id: pipelineId, context: checkpoint.context, document: plan.document };
    const port = new host.DesktopPipelineRunCompositionPort(options);
    if (lostResponse) await expect(port.compose(request, new AbortController().signal)).rejects.toThrow();
    const observers: { mockRestore(): void }[] = [];
    if (!lostResponse) {
      const originalExecute = FfmpegMediaExecutor.prototype.execute;
      observers.push(vi.spyOn(FfmpegMediaExecutor.prototype, "execute").mockImplementation(async function(this: FfmpegMediaExecutor, ...args) {
        const result = await originalExecute.apply(this, args);
        if (args[0].kind === "probe" && args[0].media.id === plan.sources[0]!.artifact.id && firstProbeSourceReads === undefined) firstProbeSourceReads = sourceReads;
        return result;
      }));
    }
    let ready: Awaited<ReturnType<typeof port.compose>>;
    const publishedBodies: unknown[] = [];
    const originalPutJson = resources.putJson.bind(resources);
    const publication = vi.spyOn(resources, "putJson").mockImplementation(async (...args) => {
      publishedBodies.push(structuredClone(args[1])); return originalPutJson(...args);
    });
    observers.push(publication);
    try { ready = await port.compose(request, new AbortController().signal); }
    finally {
      observers.forEach(observer => observer.mockRestore());
    }
    if (!lostResponse) {
      expect(publishedBodies.filter(body => compositionDigest(body) === compositionDigest(plan.document))).toHaveLength(1);
      expect(publishedBodies.filter(body => (body as {operation?:string}).operation === "compose_exact_timeline")).toHaveLength(1);
      if (styled) expect(publishedBodies.filter(body => Object.hasOwn(body as object, "planes"))).toHaveLength(1);
    }
    if (!lostResponse) expect(firstProbeSourceReads).toBe(1);
    expect(ready.thumbnail?.artifact.kind).toBe("image");
    expect(ready.thumbnail?.artifact.task_id).toBe(taskId);
    await port.verifyPublication({ ...request, publication: ready }, new AbortController().signal);
    for (const publication of [
      { ...ready, owner_id: "pipeline_missing" },
      { ...ready, receipt_ref: { ...ready.receipt_ref, digest: "f".repeat(64) } },
      { ...ready, work_ref: { ...ready.work_ref, digest: "f".repeat(64) } },
      { ...ready, size: ready.size + 1 },
    ]) await expect(port.verifyPublication({ ...request, publication }, new AbortController().signal)).rejects.toThrow();
    await expect(port.verifyPublication({ ...request, document: { ...request.document, brief: { ...request.document.brief, objective: "tampered" } }, publication: ready }, new AbortController().signal)).rejects.toThrow();
    if(styled)expect(ready.style_effects).toMatchObject({kind:"style-local-execution",root:styleSource().metadata.ref,shots:[{effects:expect.arrayContaining([expect.objectContaining({path:"layout",execution:"applied"})])}],visual_assessment:"not-assessed"});
    expect(ready.artifact.task_id).toBe(taskId); expect(ready.probe.streams).toEqual([expect.objectContaining({ codec_type: "video", width: styled ? 1080 : 160, height: styled ? 1920 : 90 })]); expect(writes).toBe(2);
    const owner = await new FilePipelineRunCompositionStore(root).get(ready.owner_id);
    expect(owner?.budget).toMatchObject({
      policy_version: shortDrama ? "short-drama-final-v1" : "pipeline-composition-v1",
      composition: { max_input_bytes: (shortDrama ? 384 : 256) * 1024 * 1024, max_duration_ms: 600_000 },
    });
    expect(owner?.snapshots.models.map(model => model.model_id)).toEqual(["text", "analysis", "animation", "shot"]);
    expect(owner?.run.origin).toEqual(run.origin); expect(owner?.sources[0]?.artifact).toEqual(plan.sources[0]!.artifact); expect(owner?.document).toEqual(plan.document);
    if (styled && owner) {
      let permitted = true;
      const verify = async (active: AbortSignal) => {
        active.throwIfAborted();
        if (!permitted) throw Error("original style owner revoked");
        const current = await new FilePipelineRunCompositionStore(root).get(owner.id);
        if (compositionDigest(current) !== compositionDigest(owner)) throw Error("original style owner changed");
      };
      const reads = vi.spyOn(resources, "resolve");
      let prepared: Awaited<ReturnType<typeof styleScenes.prepare>>;
      try {
        prepared = await styleScenes.prepare(owner, verify, new AbortController().signal);
        // Reconciliation already checks the committed bytes; do not immediately read the same scene graph again.
        expect(reads.mock.calls.filter(([ref]) => prepared.receipts.some(receipt => receipt.digest === ref.digest))).toHaveLength(0);
      } finally { reads.mockRestore(); }
      const manifest = JSON.parse(new TextDecoder().decode((await resources.resolve(prepared.receipts[0]!)).bytes));
      expect(prepared.scenes.every(scene=>scene.layers.every(layer=>layer.kind!=="raster"||layer.text?.measurement.role!=="title"))).toBe(true);
      const raster = prepared.scenes[0]!.layers.find(layer => layer.kind === "raster")!;
      if (raster.kind !== "raster" || !raster.text) throw Error("Original measured raster missing");
      const jsonPath = (digest: string) => join(tasksRoot, taskId, "resources", `j${digest.slice(0, 58)}.json`);
      const paths = [jsonPath(prepared.receipts[0]!.digest), jsonPath(manifest.planes[0].request_ref.digest), jsonPath(manifest.planes[0].host_receipt_ref.digest), jsonPath(raster.text.measurement_ref.digest), join(tasksRoot, taskId, manifest.planes[0].record.path)];
      const originalRenders = renders;
      const exactScenes = { scenes: prepared.scenes, receipts: prepared.receipts };
      const denyRepeatPublication = vi.spyOn(resources, "putJson").mockRejectedValue(Error("original scene verification attempted publication"));
      try {
        const checked = await styleScenes.prepare(owner, verify, new AbortController().signal, exactScenes);
        expect(checked.scenes).toEqual(prepared.scenes); expect(checked.receipts).toEqual(prepared.receipts);
        expect(denyRepeatPublication).not.toHaveBeenCalled(); expect(renders).toBe(originalRenders);
      } finally { denyRepeatPublication.mockRestore(); }
      for (const path of paths) {
        const original = await readFile(path);
        try {
          await writeFile(path, "corrupted original style evidence");
          await expect(styleScenes.prepare(owner, verify, new AbortController().signal)).rejects.toThrow();
          const noRepair = vi.spyOn(resources, "putJson").mockRejectedValue(Error("original evidence cannot be repaired by verification"));
          try {
            await expect(styleScenes.prepare(owner, verify, new AbortController().signal, exactScenes)).rejects.toThrow();
            expect(noRepair).not.toHaveBeenCalled();
          } finally { noRepair.mockRestore(); }
          expect(renders).toBe(originalRenders);
        } finally { await writeFile(path, original); }
      }
      for (const cancel of [false, true]) {
        const controller = new AbortController();
        const originalPut = resources.putJson.bind(resources);
        const publish = vi.spyOn(resources, "putJson").mockImplementation(async (...args) => {
          const ref = await originalPut(...args);
          if (Object.hasOwn(args[1] as object, "planes")) {
            if (cancel) controller.abort(Error("original style caller cancelled"));
            else permitted = false;
          }
          return ref;
        });
        try {
          await expect(styleScenes.prepare(owner, verify, controller.signal)).rejects.toThrow(cancel ? "original style caller cancelled" : "original style owner revoked");
          expect(renders).toBe(originalRenders);
        } finally { publish.mockRestore(); permitted = true; }
      }
    }
    if (!styled && !lostResponse) {
      const originalGet = FilePipelineRunCompositionStore.prototype.get;
      let reads = 0;
      const get = vi.spyOn(FilePipelineRunCompositionStore.prototype, "get").mockImplementation(async function(this: FilePipelineRunCompositionStore, id) {
        reads++; return reads === 2 ? undefined : originalGet.call(this, id);
      });
      const admit = vi.spyOn(FilePipelineRunCompositionStore.prototype, "admit");
      try {
        await expect(port.verifyPublication({ ...request, publication: ready }, new AbortController().signal)).rejects.toThrow();
        expect(admit).not.toHaveBeenCalled(); expect(writes).toBe(2);
      } finally { get.mockRestore(); admit.mockRestore(); }
    }
    await checkpoints.remove(taskId); await tasks.saveRun({ ...run, status: "completed" });
    expect(await new host.DesktopPipelineRunCompositionPort(options).compose(request, new AbortController().signal)).toEqual(ready); expect(writes).toBe(2);
    expect(await artifacts.get(taskId, record.path)).toEqual(bytes);
    if(dialogue&&owner){
      const signal=new AbortController().signal,denied=async()=>{throw Error("Cold quality must not render or write");};
      const reopened=()=>new host.DesktopPipelineRunCompositionPort({...options,resources:{resolve:resources.resolve.bind(resources),putJson:denied},styleScenes:new PipelineRunStyleScenes({...styleScenes.options,resources:{resolve:resources.resolve.bind(resources),putJson:denied},artifacts:{...options.artifacts,put:denied},render:{execute:denied} as never})});
      const original=await reopened().readQualityPublication(owner.id,signal);expect(original.owner).toEqual(owner);
      const manifest=JSON.parse(new TextDecoder().decode((await resources.resolve(original.publication.binding.scene_receipts[0]!)).bytes));
      const rasters=compositionSceneSchema.parse(original.publication.binding.scenes[0]).layers.filter(layer=>layer.kind==="raster");
      const quality=assessCompositionQuality({document:owner.document,artifact:original.publication.video.artifact,evidence:original.publication.video.evidence,scenes:original.publication.binding.scenes.map(scene=>compositionSceneSchema.parse(scene))});expect(quality.filter(row=>row.category==="text-bounds").map(row=>[row.targets[0]?.id,row.status])).toEqual([["dialogue:A1","pass"],["dialogue:B2","pass"],["dialogue:A3","pass"]]);
      for(const ref of [rasters[1]!.text!.measurement_ref,manifest.planes[2].host_receipt_ref,manifest.planes[1].request_ref]){
        const path=join(tasksRoot,taskId,"resources",`j${ref.digest.slice(0,58)}.json`),originalBytes=await readFile(path);await rm(path);
        try{await expect(reopened().readQualityPublication(owner.id,signal)).rejects.toThrow();}finally{await writeFile(path,originalBytes);}
      }
      const {recordFileName}=await import("../../../../packages/persistence/src/agent-record-file.js"),journalPath=join(root,"style-render-attempts-v1",recordFileName(manifest.budget_id)),journalBytes=await readFile(journalPath);await rm(journalPath);
      try{await expect(reopened().readQualityPublication(owner.id,signal)).rejects.toThrow();}finally{await writeFile(journalPath,journalBytes);}
      for(const plane of manifest.planes)await rm(join(tasksRoot,taskId,plane.record.path));
      await rm(join(tasksRoot,taskId,record.path));
      expect((await reopened().readQualityPublication(owner.id,signal)).publication.video.artifact).toEqual(ready.artifact);
    }
    const changed = structuredClone(request); changed.document.brief.objective = "different";
    await expect(port.compose(changed, new AbortController().signal)).rejects.toThrow(); expect(writes).toBe(2);
  } finally { await rm(h.root, { recursive: true, force: true }); }
}, 45000);

import { styleRenderBudgetSchema } from "@onepix/library-management";
it("admits style rendering under its exact pipeline-run owner without creation identity", () => {
  expect(styleRenderBudgetSchema.safeParse({ schema_version: 1, id: "pipeline_style_original", task_id: taskId, scope: { kind: "global" }, parent: { kind: "pipeline-run", id: "pipeline_original", digest: "a".repeat(64) }, policy_version: 1, created_at: "2026-09-12T00:00:00Z", max_attempts: 1, max_bytes: 1024, max_duration_ms: 1000 }).success).toBe(true);
});

import { FileResourceOwnerRepository, FileResourceAttachmentStore, FileStyleRenderAttemptStore, resourceOwnerCommandDigest } from "@onepix/persistence";
import { pipelineCheckpointSchema, styleProfileBodySchema } from "@onepix/domain";
import type { ResourceOwnerCommit } from "@onepix/application";
import { source as styleSource } from "../../../../packages/resources/test/style-profile-fixture.js";
import { StyleFontLoader, StylePlanePublisher, ImmutableTemplateBundleLoader } from "@onepix/resources/node";
import { assessCompositionQuality,compositionSceneSchema,renderTextMeasurementsSchema } from "@onepix/media";
import { PipelineRunStyleScenes } from "../../src/utility/composition/pipeline-run-style-owner.js";
import { TemplateRenderService } from "../../src/utility/media/template-render-service.js";

it("requires original materialization receipts for animation inputs, not the generated video", async () => {
  const { requiresPipelineSourceReceipt } = await import("../../src/utility/composition/full-pipeline-port.js");
  const shot = { source: { id: "original-image" } };
  expect(requiresPipelineSourceReceipt("materialized", shot)).toBe(true);
  expect(requiresPipelineSourceReceipt("animated", shot)).toBe(false);
  expect(requiresPipelineSourceReceipt("speech", shot)).toBe(false);
  expect(requiresPipelineSourceReceipt("visual", shot)).toBe(true);
  expect(requiresPipelineSourceReceipt("visual", {source_work:{id:"adopted",revision:0}})).toBe(true);
  expect(requiresPipelineSourceReceipt("visual", undefined)).toBe(false);
  expect(requiresPipelineSourceReceipt("music", undefined)).toBe(true);
  expect(requiresPipelineSourceReceipt("effect", undefined)).toBe(true);
});

it("requires the exact logical source and destination shot in final inventory receipts",async()=>{
 const {verifyPipelineSourceInventory}=await import("../../src/utility/composition/full-pipeline-port.js");
 const artifact={schema_version:1,id:`art_${"l".repeat(26)}`,task_id:"task_original",kind:"image",digest:"a".repeat(64)},ref={schema_version:1,id:`res_${"l".repeat(26)}`,task_id:"task_original",digest:"b".repeat(64)},selected={id:"adopted_original",revision:4};
 const expected={run:{task_id:"task_original"},request:{input:{}},workspace:{task_id:"task_original"},workspace_root_digest:"c".repeat(64)},input={authoring:{shots:[{id:"shot_original",source_work:selected}]}},inventory=[{operation:"visual",frame_index:0,artifact,source_receipt:ref}];
 const materialization={phase:"production",...expected,intended:{artifact},selection:{kind:"creation-artifact",original:selected,target:{role:"visual",shot_id:"shot_original"}},logical_selection:{kind:"creation-work",original:selected,target:{role:"visual",shot_id:"shot_original"}}};
 const verify=(value:unknown)=>verifyPipelineSourceInventory(inventory as never,input as never,expected as never,async()=>value as never);
 await verify(materialization);
 await expect(verify({...materialization,logical_selection:{...materialization.logical_selection,target:{role:"visual",shot_id:"other_shot"}}})).rejects.toThrow("pipeline_composition_source_materialization_mismatch");
 await expect(verify({...materialization,logical_selection:undefined})).rejects.toThrow("pipeline_composition_source_materialization_mismatch");
});

it("uses a fresh guarded exact-record read for composition and checks cancellation after it", async () => {
  const h = await harness();
  try {
    const artifacts = new FsArtifactStore(join(h.root, "tasks"), { now: () => new Date("2026-09-12T00:00:00Z") });
    const bytes = imageBytes([80, 120, 30]);
    const record = await artifacts.put({ task_id: taskId, path: "original/source.png", kind: "image", bytes });
    const artifact = imagePlan([bytes]).sources[0]!.artifact;
    const original = artifacts.getVerified.bind(artifacts);
    const reads = vi.spyOn(artifacts, "getVerified"), list = vi.spyOn(artifacts, "list"), get = vi.spyOn(artifacts, "get");
    try {
      await expect(verifiedCompositionBytes(artifacts, artifact, record, new AbortController().signal)).resolves.toEqual(new Uint8Array(bytes));
      expect(reads).toHaveBeenCalledTimes(1); expect(list).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
      const controller = new AbortController();
      reads.mockImplementation(async expected => { const value = await original(expected); controller.abort(Error("source read cancelled")); return value; });
      await expect(verifiedCompositionBytes(artifacts, artifact, record, controller.signal)).rejects.toThrow("source read cancelled");
    } finally { reads.mockRestore(); list.mockRestore(); get.mockRestore(); }
    const manifestPath = join(h.root, "tasks", taskId, "artifacts.json");
    await writeFile(manifestPath, JSON.stringify({ schema_version: 1, artifacts: [{ ...record, created_at: "2026-09-13T00:00:00Z" }] }));
    await expect(verifiedCompositionBytes(artifacts, artifact, record, new AbortController().signal)).rejects.toThrow("composition_artifact_record_mismatch");
    await writeFile(manifestPath, JSON.stringify({ schema_version: 1, artifacts: [record] }));
    await writeFile(join(h.root, "tasks", taskId, record.path), imageBytes([10, 20, 30]));
    await expect(verifiedCompositionBytes(artifacts, artifact, record, new AbortController().signal)).rejects.toThrow();
  } finally { await rm(h.root, { recursive: true, force: true }); }
});

it.each([
  // Limits for one FFmpeg pass (64 planes or 22 audio inputs) can trigger
  // multiple passes without exceeding the episode budget.
  { shots: 33, audio: 0, expected: "multiple-passes" },
  { shots: 27, audio: 23, expected: "multiple-passes" },
  // 16 logos and 112 captions fit exactly. Only the final extra cue tips it over.
  { shots: 16, audio: 0, expected: "exact-limit" },
  { shots: 16, audio: 0, expected: "plane-overflow" },
  { shots: 5, audio: 128, expected: "source-overflow" }, // plus the one visual
  { shots: 2, audio: 0, expected: "layer-overflow" },
] as const)('resolves every caption and logo layout before aggregate overflow effects: $shots shots, $audio audio sources ($expected)',async({shots,audio,expected})=>{
 const late = expected === "layer-overflow";
 const allowed = expected === "multiple-passes" || expected === "exact-limit";
 const h=await harness();try{
  const {defaultStyleBrand,defaultStyleLayout,shotPerformanceSchema}=await import('@onepix/domain'),{resourceContentDigest}=await import('@onepix/persistence'),clock={now:()=>new Date('2026-09-12T00:00:00Z')},tasksRoot=join(h.root,'tasks'),artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot),bytes=imageBytes([10,20,30]),plan=imagePlan([bytes]);
  const file={schema_version:1 as const,owner:{id:'brand_logo',kind:'style' as const,scope:{kind:'global' as const}},id:`resource_file_${'a'.repeat(64)}`,manifest_digest:'a'.repeat(64),digest:compositionDigest('unused'),byte_length:bytes.length,media_type:'image/png' as const};
  file.digest=(await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
  const body={schema_version:2 as const,style_type:'brand' as const,description:'Logo aggregate preflight',spec:{...defaultStyleBrand,logo:file}},metadata={...styleSource().metadata,ref:{...styleSource().metadata.ref,id:file.owner.id}},brand={metadata:{...metadata,ref:{...metadata.ref,digest:resourceContentDigest({metadata,body})}},body};
  let profile:import('@onepix/domain').StyleSourceRevision=brand;const profiles:import('@onepix/domain').StyleSourceRevision[]=[brand];
  if(late){
   const layoutBody={schema_version:2 as const,style_type:'layout' as const,description:'Late static layer overflow',spec:{...defaultStyleLayout,decorations:Array.from({length:8},(_,i)=>({kind:'rect' as const,id:`shape-${i}`,region:{x:0,y:0,width:0.1,height:0.1},color:'accent' as const,opacity:1,border_color:'ink' as const,border_width_px:0,corner_radius_px:0,placement:'above-media' as const}))}},layoutMetadata={...metadata,ref:{...metadata.ref,id:'layout'}},layout={metadata:{...layoutMetadata,ref:{...layoutMetadata.ref,digest:resourceContentDigest({metadata:layoutMetadata,body:layoutBody})}},body:layoutBody};
   const presetBody={schema_version:2 as const,style_type:'preset' as const,description:'Late layers',spec:{schema_version:1 as const,layout:{...layout.metadata.ref,kind:'style' as const},brand:{...brand.metadata.ref,kind:'style' as const},art:null,camera:null}},presetMetadata={...metadata,ref:{...metadata.ref,id:'preset'}};profile={metadata:{...presetMetadata,ref:{...presetMetadata.ref,digest:resourceContentDigest({metadata:presetMetadata,body:presetBody})}},body:presetBody};profiles.push(layout,profile);
  }
  plan.document.shots=Array.from({length:shots},(_,i)=>({...structuredClone(plan.document.shots[0]!),id:`shot_${i}`,caption:'caption'}));plan.document.timeline.clips=plan.document.shots.map((shot,i)=>({...structuredClone(plan.document.timeline.clips[0]!),id:`clip_${i}`,shot_id:shot.id,start_frame:i*30}));plan.document.brief.output.duration_frames=shots*30;plan.document.resource_bindings=[{ref:profile.metadata.ref}];
  for (const [index, shot] of plan.document.shots.entries()) {
    const last = index === shots - 1;
    if (!(late && last) && expected !== "exact-limit" && expected !== "plane-overflow") continue;
    const count = last && expected !== "exact-limit" ? 8 : 7;
    const ids = Array.from({ length: count }, (_, i) => `u_${index}_${i}`);
    delete shot.caption;
    shot.performance = shotPerformanceSchema.parse({
      schema_version: 2, shot_id: shot.id, layout: { id: "room", revision: 0, digest: "a".repeat(64) },
      visible_instance_ids: [], dialogue_cues: ids.map(utterance_id => ({ utterance_id, delivery: "off_screen" })),
      speaker_targets: [], views: [], start_states: [], end_states: [], action: "", gaze: "", axis_id: "axis",
    });
    shot.dialogue_captions = { schema_version: 1, cues: ids.map((utterance_id, i) => ({
      utterance_id, text: "caption", start_frame: i * 3, duration_frames: 3, text_source: "screenplay", timing_source: "clock",
    })) };
  }
  plan.document.audio_tracks=[{id:'audio',role:'source',locked:false,clips:Array.from({length:audio},(_,i)=>({id:`a_${i}`,artifact:{id:`audio_${i}`,revision:0},start_frame:i,duration_frames:1,source_in_frame:0,gain:1}))}];
  const audioSources:unknown[]=[];
  if(audio){const wav=await h.run(['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','0.1','-c:a','pcm_s16le'],'wav'),audioRecord=await artifacts.put({task_id:taskId,kind:'audio',path:'audio.wav',bytes:wav.bytes}),audioArtifact=(await import("@onepix/domain")).artifactRefSchema.parse({schema_version:1,id:`art_${audioRecord.sha256.slice(0,26)}`,task_id:taskId,kind:"audio",digest:audioRecord.sha256});for(let i=0;i<audio;i++){const original={id:`audio_${i}`,revision:0,digest:audioRecord.sha256};plan.document.artifacts.push({...original,kind:'audio',content:audioArtifact,dependencies:[]});audioSources.push({original,artifact:audioArtifact,record:audioRecord,evidence:{kind:'audio',audio:{samples:4800,sample_rate:48000,channels:2}}});}}
  const record=await artifacts.put({task_id:taskId,kind:'image',path:'source.png',bytes}),managedPath=join(h.root,'managed');await mkdir(managedPath);const managed=await realpath(managedPath);const dispatch=vi.fn(async()=>{throw Error('Unexpected renderer effect');}),put=vi.spyOn(artifacts,'put'),putJson=vi.spyOn(resources,'putJson');
  const owner={schema_version:1,id:'original_owner',run:{task_id:taskId,created_at:clock.now().toISOString()},scope:{kind:'global'},document:plan.document,document_digest:compositionDigest(plan.document),sources:[{...plan.sources[0]!,record},...audioSources],request:{input:{}}};
  // On allowed inputs stop immediately after preflight, before publishing the first logo.
  const accepted = Error("preflight accepted");
  const loadLogo = vi.fn(async () => {
    if (allowed) throw accepted;
    return { bytes };
  });
  const scenes=new PipelineRunStyleScenes({styles:{readRevision:async(_context:unknown,ref:{id:string})=>({status:'ok',value:profiles.find(value=>value.metadata.ref.id===ref.id)})} as never,artifacts,resources,images:{load:loadLogo} as never,attempts:new FileStyleRenderAttemptStore(h.root),publisher:new StylePlanePublisher(managed),fonts:new StyleFontLoader({packagedRoot:new URL('../../../../resources',import.meta.url).pathname,files:new FileResourceAttachmentStore({root:h.root,isSystemId:()=>false})}),render:{execute:dispatch} as never});
  let failure:unknown;try{await scenes.prepare(owner as never,async()=>{},new AbortController().signal);}catch(error){failure=error;}
  expect(put).not.toHaveBeenCalled();expect(putJson).not.toHaveBeenCalled();expect(dispatch).not.toHaveBeenCalled();
  if (allowed) {
    expect(loadLogo).toHaveBeenCalledTimes(1);
    expect(failure).toBe(accepted);
  } else {
    expect(loadLogo).not.toHaveBeenCalled();
    expect(String(failure)).toContain({
      "plane-overflow": "Style scene aggregate exceeds finite composition capacity",
      "source-overflow": "Creation scene exceeds finite composition capacity",
      "layer-overflow": "Style scene exceeds finite layer or render budget capacity",
    }[expected]);
  }
 }finally{vi.restoreAllMocks();await rm(h.root,{recursive:true,force:true});}
});
