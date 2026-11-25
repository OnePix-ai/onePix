import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { unwrapResource } from "@onepix/application";
import { FileResourceAttachmentStore, FileStylePreviewTaskOwner, FileStyleRenderAttemptStore, FsArtifactStore, FsProjectRepository, TaskResourceStore } from "@onepix/persistence";
import { ImmutableTemplateBundleLoader, StyleFontLoader, StylePlanePublisher } from "@onepix/resources/node";
import { TemplateRenderService } from "../src/utility/media/template-render-service.js";
import { StyleSceneRenderService } from "../src/utility/media/style-scene-render-service.js";
import { StylePlaneRenderService, type AuthorizedStylePlane } from "../src/utility/media/style-render-service.js";
import { scDigest, systemFontFixture } from "../../../packages/resources/test/style-profile-fixture.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const fixtureRoot = resolve("packages/media/test/fixtures/composition-style");
const fixture = JSON.parse(await readFile(join(fixtureRoot, "fixture.json"), "utf8"));
const capture = fixture.renders.find((value: { file: string }) => value.file === "title-640x360.png");
const png = new Uint8Array(await readFile(join(fixtureRoot, capture.file)));
const measured = JSON.parse(capture.observed_measurement_bytes);
const signal = () => new AbortController().signal;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function setup() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-style-host-receipt-"))); roots.push(root);
  const tasksRoot = join(root, "tasks"), managedRoot = join(root, "managed");
  await mkdir(managedRoot);
  const context = { actor: "agent" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_preview", timestamp: "2026-09-08T00:00:00Z" };
  const taskOwner = new FileStylePreviewTaskOwner({ root: join(root, "owners"), tasksRoot, projects: new FsProjectRepository(join(root, "projects")), ids: { nextTaskId: () => capture.original_render_task_id } });
  const admission = unwrapResource(await taskOwner.ensure(context, {
    schema_version: 1, purpose: "representative", style: fixture.source_profile.metadata.ref, scene_digest: "a".repeat(64),
    budget: { max_render_attempts: 2, max_duration_ms: 30_000 },
    media_budget: {
      policy_version: 1,
      composition: { max_attempts: 1, max_input_bytes: 256 * 1024 * 1024, max_output_bytes: 512 * 1024 * 1024, max_duration_ms: 120_000 },
      thumbnail: { max_attempts: 1, max_input_bytes: 512 * 1024 * 1024, max_output_bytes: 24 * 1024 * 1024, max_duration_ms: 30_000 },
    },
  }));
  const value: AuthorizedStylePlane = {
    budget: { schema_version: 1, id: "style_render_budget_test", task_id: admission.task_id, scope: admission.scope, parent: { kind: "representative", id: admission.operation_id, digest: "b".repeat(64) }, policy_version: 1, created_at: admission.created_at, max_attempts: 2, max_bytes: 48 * 1024 * 1024, max_duration_ms: 30_000 },
    context, profile: fixture.source_profile, scene: structuredClone(capture.resolved_scene.input),
    work: { id: "preview_work", revision: 0, digest: "c".repeat(64) }, role: "title", timing: { start_frame: 0, duration_frames: 30 },
  };
  let dispatches = 0, failBridge = false, permitted = true, serial = 0;
  const fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files: new FileResourceAttachmentStore({ root: join(root, "files"), isSystemId: () => false }) });
  const render = new TemplateRenderService({
    bundleLoader: new ImmutableTemplateBundleLoader(managedRoot),
    ids: { nextRenderRequestId: () => `render_${String(++serial).padStart(26, "0")}`, nextCorrelationId: () => `correlation_${String(++serial).padStart(26, "0")}` },
    bridge: { render: async payload => {
      dispatches++;
      if (failBridge) throw new Error("renderer connection lost");
      // Replayed actual development capture tests host receipt plumbing, not a fresh renderer attestation.
      return { schema_version: 1, correlation_id: payload.request.correlation_id, task_id: payload.request.task_id, width: 640, height: 360, has_alpha: true, png: png.slice().buffer, png_sha256: digest(png), diagnostics: [], render_duration_ms: 50, text_measurements: [payload.request.parameters.caption ? JSON.parse(fixture.renders.find((value: { file: string }) => value.file === "caption-640x360.png").observed_measurement_bytes) : measured] };
    } },
  });
  const artifacts = new FsArtifactStore(tasksRoot, { now: () => new Date(context.timestamp) });
  const resources = new TaskResourceStore(tasksRoot);
  const options = {
    authority: { resolve: async () => { if (!permitted) throw new Error("authority revoked"); return structuredClone(value); } },
    fonts, publisher: new StylePlanePublisher(managedRoot), render, resources, artifacts,
    attempts: new FileStyleRenderAttemptStore(join(root, "protected")),
  };
  const intent = { budget_id: value.budget.id, plane_id: "shot.first.title" };
  return { root, tasksRoot, options, intent, value, artifacts, resources, count: () => dispatches, fail: () => { failBridge = true; }, revoke: () => { permitted = false; } };
}

it("persists original measured text and raster identity and verifies them after a new host instance", async () => {
  const test = await setup();
  const result = await new StylePlaneRenderService(test.options).reconcile(test.intent, signal());
  expect(result.status).toBe("ready"); if (result.status !== "ready") throw new Error("Expected actual stored raster");
  expect(result.plane.text?.measurement.bounds).toEqual(measured.bounds);
  expect(result.plane.text?.measurement.work).toEqual({ id: "preview_work", revision: 0 });
  expect(new Uint8Array((await test.artifacts.get(result.plane.artifact.task_id, result.record.path))!)).toEqual(png);
  const measurement = await test.resources.resolve(result.plane.text!.measurement_ref);
  expect(JSON.parse(new TextDecoder().decode(measurement.bytes))).toEqual(result.plane.text!.measurement);
  expect(await new StylePlaneRenderService(test.options).verify(test.intent, result.host_receipt_ref, signal())).toEqual(result);
  expect(await new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).toEqual(result);
  expect(test.count()).toBe(1);
  const forged = await test.resources.putJson(test.value.budget.task_id, { renderer_id: "onepix.render-window", bounds: measured.bounds });
  await expect(new StylePlaneRenderService(test.options).verify(test.intent, forged, signal())).rejects.toThrow(/receipt/);
});

it("binds the stored system font to the original scene measurement", async () => {
  const test = await setup();
  const { pin, bytes } = systemFontFixture();
  const resource = await test.resources.putDerivedFont(pin.resource.task_id, { bytes, displayName: pin.name, sourceKey: `system-font-${"a".repeat(64)}` }, async () => {});
  test.value.scene.title_font_pin = { ...pin, resource };
  const authority = { resolve: async () => {
    const value = await test.options.authority.resolve();
    return { budget: value.budget, context: value.context, profile: value.profile, scene: value.scene, work: value.work, timings: { title: value.timing } };
  } };
  const render = new StyleSceneRenderService({ ...test.options, authority });
  const intent = { budget_id: test.value.budget.id, shot_id: test.value.scene.shot_id };
  const result = await render.reconcile(intent, signal());
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error("Expected an original scene capture");
  expect(result.scene.layers.find(layer => layer.kind === "raster")).toMatchObject({
    text: { measurement: { font_digests: [resource.digest, scDigest] } },
  });
  test.value.scene.title_font_pin.name = "Different face";
  await expect(render.verify(intent, result.manifest_ref, signal())).rejects.toThrow(/font identity/u);
  expect(test.count()).toBe(1);
});

it("recovers the original verified capture after artifact publication is interrupted", async () => {
  const test = await setup(); let interrupted = false;
  const artifacts = { list: test.artifacts.list.bind(test.artifacts), get: test.artifacts.get.bind(test.artifacts), put: async (input: Parameters<FsArtifactStore["put"]>[0]) => {
    const record = await test.artifacts.put(input);
    if (!interrupted) { interrupted = true; throw new Error("publication acknowledgement lost"); }
    return record;
  } };
  await expect(new StylePlaneRenderService({ ...test.options, artifacts }).reconcile(test.intent, signal())).rejects.toThrow(/acknowledgement/);
  const recovered = await new StylePlaneRenderService(test.options).reconcile(test.intent, signal());
  expect(recovered.status).toBe("ready"); expect(test.count()).toBe(1);
  expect(await test.artifacts.list(test.value.budget.task_id)).toHaveLength(1);
});

it("keeps unknown requests pending without dispatching again and rechecks authority on every access", async () => {
  const test = await setup(); test.fail();
  await expect(new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).rejects.toThrow(/connection/);
  expect(await new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).toMatchObject({ status: "pending", reason: "renderer_outcome_unknown" });
  expect(test.count()).toBe(1);
  test.value.work.revision = 1;
  await expect(new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).rejects.toThrow(/conflict/);
  test.revoke();
  await expect(new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).rejects.toThrow(/revoked/);
});

it("rejects changed raster bytes instead of rerendering a terminal request", async () => {
  const test = await setup();
  const result = await new StylePlaneRenderService(test.options).reconcile(test.intent, signal());
  if (result.status !== "ready") throw new Error("Expected stored raster");
  await writeFile(join(test.tasksRoot, result.record.task_id, result.record.path), Buffer.from("substituted"));
  await expect(new StylePlaneRenderService(test.options).verify(test.intent, result.host_receipt_ref, signal())).rejects.toThrow();
  expect(test.count()).toBe(1);
});

it("shares one renderer dispatch when identical reconciliations race", async () => {
  const test = await setup();
  const results = await Promise.all([
    new StylePlaneRenderService(test.options).reconcile(test.intent, signal()),
    new StylePlaneRenderService(test.options).reconcile(test.intent, signal()),
  ]);
  expect(results.every(value => value.status === "ready" || value.status === "pending")).toBe(true);
  expect(test.count()).toBe(1);
  expect((await new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).status).toBe("ready");
});

it("keeps an authenticated capture pending if its PNG never reached publication", async () => {
  const test = await setup();
  const artifacts = { list: test.artifacts.list.bind(test.artifacts), get: test.artifacts.get.bind(test.artifacts), put: async () => { throw new Error("disk unavailable before PNG publication"); } };
  await expect(new StylePlaneRenderService({ ...test.options, artifacts }).reconcile(test.intent, signal())).rejects.toThrow(/disk/);
  expect(await new StylePlaneRenderService(test.options).reconcile(test.intent, signal())).toMatchObject({ status: "pending", reason: "raster_publication_incomplete" });
  expect(test.count()).toBe(1);
});

it.each(["pending", "refused", "pending-then-refused", "cancelled"] as const)("settles both independent scene text planes before %s without publishing a scene", async outcome => {
  const test = await setup();
  test.value.budget.parent.kind = "creation";
  test.value.scene.caption = fixture.renders.find((value: { file: string }) => value.file === "caption-640x360.png").resolved_scene.input.caption;
  const authority = { resolve: async () => {
    const value = await test.options.authority.resolve();
    return { budget: value.budget, context: value.context, profile: value.profile, scene: value.scene, work: value.work, timings: { title: value.timing, caption: value.timing } };
  } };
  const releases: (() => void)[] = [], gates = [new Promise<void>(resolve => releases.push(resolve)), new Promise<void>(resolve => releases.push(resolve))];
  const calls: string[] = [], original = Error(`scene_plane_${outcome}`), controller = new AbortController();
  const plane = vi.spyOn(StylePlaneRenderService.prototype, "reconcile").mockImplementation(async intent => {
    const index = calls.length; calls.push((intent as { plane_id: string }).plane_id);
    await gates[index];
    if (outcome === "refused" && index === 0) throw original;
    if (outcome === "pending-then-refused" && index === 1) throw original;
    return { status: "pending", reason: "renderer_outcome_unknown", request_id: `render_${String(index).padStart(26, "0")}` };
  });
  const publish = vi.spyOn(test.resources, "putJson");
  let settled = false;
  const result = new StyleSceneRenderService({ ...test.options, authority }).reconcile({ budget_id: test.value.budget.id, shot_id: test.value.scene.shot_id }, controller.signal)
    .then(value => ({ value, error: undefined }), error => ({ value: undefined, error }))
    .then(value => { settled = true; return value; });
  try {
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 1000, interval: 10 });
    expect(new Set(calls).size).toBe(2);
    if (outcome === "cancelled") controller.abort(original);
    releases[0]!(); await new Promise(resolve => setImmediate(resolve));
    expect(settled).toBe(false);
    releases[1]!();
    const observed = await result;
    if (outcome === "pending") expect(observed.value).toEqual({ status: "pending", reason: "renderer_outcome_unknown", request_id: `render_${"0".repeat(26)}` });
    else expect(observed.error).toBe(original);
    expect(publish).not.toHaveBeenCalled(); expect(test.count()).toBe(0);
  } finally {
    releases.forEach(release => release()); await result;
    plane.mockRestore(); publish.mockRestore();
  }
});

it("does not queue another representative text render behind an uncertain capture", async () => {
  const test = await setup();
  test.value.scene.caption = "Illustrative dialogue";
  const authority = { resolve: async () => {
    const value = await test.options.authority.resolve();
    return { ...value, timings: { title: value.timing, caption: value.timing } };
  } };
  const stopped = { status: "pending" as const, reason: "renderer_outcome_unknown" as const, request_id: "render_pending" };
  const plane = vi.spyOn(StylePlaneRenderService.prototype, "reconcile").mockResolvedValue(stopped);
  try {
    const render = new StyleSceneRenderService({ ...test.options, authority });
    await expect(render.reconcile({ budget_id: test.value.budget.id, shot_id: test.value.scene.shot_id }, signal())).resolves.toEqual(stopped);
    expect(plane).toHaveBeenCalledTimes(1);
  } finally { plane.mockRestore(); }
});

it.each(["revoked", "changed"] as const)("refuses a scene whose original authority is %s after its plane settles", async refusal => {
  const test = await setup();
  const ready = await new StylePlaneRenderService(test.options).reconcile(test.intent, signal());
  if (ready.status !== "ready") throw Error("Original plane was not published");
  const authority = { resolve: async () => {
    const value = await test.options.authority.resolve();
    return { budget: value.budget, context: value.context, profile: value.profile, scene: value.scene, work: value.work, timings: { title: value.timing } };
  } };
  const plane = vi.spyOn(StylePlaneRenderService.prototype, "reconcile").mockImplementation(async () => {
    if (refusal === "revoked") test.revoke(); else test.value.work.revision++;
    return ready;
  });
  const publish = vi.spyOn(test.resources, "putJson");
  try {
    await expect(new StyleSceneRenderService({ ...test.options, authority }).reconcile({ budget_id: test.value.budget.id, shot_id: test.value.scene.shot_id }, signal())).rejects.toThrow(refusal === "revoked" ? "authority revoked" : "authority changed");
    expect(publish).not.toHaveBeenCalled(); expect(test.count()).toBe(1);
  } finally { plane.mockRestore(); publish.mockRestore(); }
});

it("publishes and verifies an ordered scene manifest from original host receipts", async () => {
  const test = await setup();
  const authority = { resolve: async () => {
    const value = await test.options.authority.resolve();
    return { budget: value.budget, context: value.context, profile: value.profile, scene: value.scene, work: value.work, timings: { title: value.timing } };
  } };
  const options = { ...test.options, authority };
  const intent = { budget_id: test.value.budget.id, shot_id: test.value.scene.shot_id };
  const result = await new StyleSceneRenderService(options).reconcile(intent, signal());
  if (result.status !== "ready") throw new Error("Expected complete scene layers");
  expect(result.scene.layers.map(value => value.kind)).toEqual(["media", "raster"]);
  expect(result.scene.shot_id).toBe(test.value.scene.shot_id);
  expect(result.scene.media).toEqual({ rect: { x: 0, y: 0, width: 640, height: 360 }, fit: "cover", position: "center", corner_radius_px: 0 });
  const exact = await test.resources.resolve(result.manifest_ref);
  expect(JSON.parse(new TextDecoder().decode(exact.bytes)).scene).toEqual(result.scene);
  expect(await new StyleSceneRenderService(options).verify(intent, result.manifest_ref, signal())).toEqual(result);
  expect(test.count()).toBe(1);
  const original = JSON.parse(new TextDecoder().decode(exact.bytes));
  const raster = result.scene.layers.find(layer => layer.kind === "raster");
  if (raster?.kind !== "raster" || !raster.text) throw Error("Expected original measured plane");
  const paths = [
    join(test.tasksRoot, result.manifest_ref.task_id, "resources", `j${raster.text.measurement_ref.digest.slice(0, 58)}.json`),
    join(test.tasksRoot, result.manifest_ref.task_id, original.planes[0].record.path),
  ];
  const denyPublication = vi.spyOn(test.resources, "putJson").mockRejectedValue(Error("verification attempted publication"));
  try {
    expect(await new StyleSceneRenderService(options).verify(intent, result.manifest_ref, signal())).toEqual(result);
    for (const path of paths) {
      const bytes = await readFile(path);
      await rename(path, `${path}-preserved`);
      try {
        await expect(new StyleSceneRenderService(options).verify(intent, result.manifest_ref, signal())).rejects.toThrow();
        await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await readFile(`${path}-preserved`)).toEqual(bytes);
      } finally { await rename(`${path}-preserved`, path); }
    }
    const refusal = Error("original font unavailable");
    const font = vi.spyOn(test.options.fonts, "load").mockRejectedValueOnce(refusal);
    try { await expect(new StyleSceneRenderService(options).verify(intent, result.manifest_ref, signal())).rejects.toBe(refusal); }
    finally { font.mockRestore(); }
    const controller = new AbortController(), cancelled = Error("original scene verification cancelled"); controller.abort(cancelled);
    await expect(new StyleSceneRenderService(options).verify(intent, result.manifest_ref, controller.signal)).rejects.toBe(cancelled);
    expect(denyPublication).not.toHaveBeenCalled(); expect(test.count()).toBe(1);
  } finally { denyPublication.mockRestore(); }
  const forged = await test.resources.putJson(test.value.budget.task_id, { ...JSON.parse(new TextDecoder().decode(exact.bytes)), scene: { ...result.scene, background: "#123456" } });
  await expect(new StyleSceneRenderService(options).verify(intent, forged, signal())).rejects.toThrow(/manifest/);
  expect(test.count()).toBe(1);
});


it("keeps three identical dialogue captions as distinct timed host captures and rejects cold manifest substitutions", async () => {
  const test = await setup();
  const caption = fixture.renders.find((value: { file: string }) => value.file === "caption-640x360.png").resolved_scene.input.caption;
  test.value.scene.caption = caption;
  test.value.budget.max_attempts = 4; test.value.budget.max_bytes *= 2; test.value.budget.max_duration_ms *= 2;
  const text = [{role:"title" as const, content:test.value.scene.title!,start_frame:0,duration_frames:30},
    ...["A1","B2","A3"].map((utterance_id,index)=>({role:"caption" as const,utterance_id,content:caption,start_frame:index*10,duration_frames:10}))];
  const authority = {resolve:async()=>{const value=await test.options.authority.resolve();return {...value,text,timings:{title:value.timing,caption:value.timing}};}};
  const options={...test.options,authority}, intent={budget_id:test.value.budget.id,shot_id:test.value.scene.shot_id};
  const ready=await new StyleSceneRenderService(options).reconcile(intent,signal());
  if(ready.status!=="ready")throw Error("Expected exact dialogue scene");
  const planes=ready.scene.layers.filter(layer=>layer.kind==="raster");
  expect(planes).toHaveLength(4);
  expect(planes.map(plane=>[plane.text?.measurement.schema_version===2?plane.text.measurement.utterance_id:undefined,plane.start_frame,plane.duration_frames])).toEqual([[undefined,0,30],["A1",0,10],["B2",10,10],["A3",20,10]]);
  expect(new Set(planes.map(plane=>plane.id)).size).toBe(4);
  expect(planes.every(plane=>plane.id.length<=128&&plane.text?.measurement.schema_version===2)).toBe(true);
  expect(test.count()).toBe(4);
  const exact=await test.resources.resolve(ready.manifest_ref),manifest=JSON.parse(new TextDecoder().decode(exact.bytes));
  expect(manifest.schema_version).toBe(2);
  expect(await new StyleSceneRenderService(options).verify(intent,ready.manifest_ref,signal())).toEqual(ready);
  for(const change of ["omit-third","swap","extra","wrong-second"]){
    const forged=structuredClone(manifest);
    if(change==="omit-third"){forged.planes.pop();forged.scene.layers.pop();}
    if(change==="swap")[forged.scene.layers[2],forged.scene.layers[3]]=[forged.scene.layers[3],forged.scene.layers[2]];
    if(change==="extra")forged.planes.push(forged.planes[1]);
    if(change==="wrong-second")forged.scene.layers[3].text.measurement.utterance_id="A1";
    const ref=await test.resources.putJson(test.value.budget.task_id,forged);
    await expect(new StyleSceneRenderService(options).verify(intent,ref,signal())).rejects.toThrow();
  }
  expect(test.count()).toBe(4);
});

it("rejects real scene layer overflow before dispatching any caption request",async()=>{
 const test=await setup(),caption=fixture.renders.find((value:{file:string})=>value.file==='caption-640x360.png').resolved_scene.input.caption;
 test.value.scene.title=null;test.value.scene.caption=caption;test.value.budget.max_attempts=16;test.value.budget.max_bytes=16*24*1024*1024;test.value.budget.max_duration_ms=16*30000;
 const text=Array.from({length:16},(_,i)=>({role:'caption' as const,utterance_id:`u_${i}`,content:caption,start_frame:i,duration_frames:1}));
 const authority={resolve:async()=>({...await test.options.authority.resolve(),text})};
 await expect(new StyleSceneRenderService({...test.options,authority}).reconcile({budget_id:test.value.budget.id,shot_id:test.value.scene.shot_id},signal())).rejects.toThrow(/capacity/);
 expect(test.count()).toBe(0);
});
