import { requireVideoCreationDocument } from "@onepix/domain";
import { mkdtemp, rm, writeFile, symlink, readFile, readdir, lstat, rename, mkdir } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import * as agentRecords from "../src/agent-record-file.js";
import { videoCreationDocumentSchema, type CreationAudioTrack } from "@onepix/domain";
import { CreationSessionService, CreationOperationService, type CreationOperationPort } from "@onepix/application";
import { FileCreationSessionStore } from "../src/creation-session-store.js";
import {
  recordFileName,
  writeAgentRecord,
  recoverInterruptedAgentStoreWrites,
} from "../src/agent-record-file.js";
import { creationFixture } from "../../application/test/creation-fixture.js";
const id = `task_session_${"a".repeat(26)}`;
const roots: string[] = [];
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readdir: vi.fn(actual.readdir) };
});
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true
  })));
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "creation-store-"));
  roots.push(root);
  const store = new FileCreationSessionStore(root);
  const service = new CreationSessionService({
    store,
    clock: {
      now: () => new Date("2026-09-07T00:00:00.000Z")
    }
  });
  const state = await service.create({
    task_session_id: id,
    scope: "global",
    document: videoCreationDocumentSchema.parse(creationFixture()),
    execution_policy: {
      schema_version: 1,
      mode: "interactive"
    },
    resource_catalog_revision: 0
  });
  return {
    root,
    store,
    service,
    state
  };
}
it("keeps missing creation session and snapshot lookups read-only", async () => {
  const root = await mkdtemp(join(tmpdir(), "creation-store-missing-"));
  roots.push(root);
  const store = new FileCreationSessionStore(root);
  const before = await readdir(root);
  expect(await store.get(id)).toBeUndefined();
  expect(await store.getDocument(id, 0)).toBeUndefined();
  expect(await readdir(root)).toEqual(before);
});
it("reads current creation state and immutable snapshots without initializing persistent directories", async () => {
  const { store, state } = await setup();
  const initialize = vi.spyOn(agentRecords, "agentRecordNamespaceReference");
  try {
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(await store.get(id)).toEqual(state);
      expect(await store.getDocument(id, 0)).toEqual(state.document);
    }
    expect(initialize).not.toHaveBeenCalled();
  } finally { initialize.mockRestore(); }
});
it("rejects replacement of the session directory between quarantine inspection and record reading", async () => {
  const { root, store } = await setup();
  const directory = join(root, "creation-sessions-v2"), name = recordFileName(id);
  const original = await readFile(join(directory, name));
  const originalRead = (await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")).readdir;
  let replaced = false;
  const inspect = vi.spyOn(fs, "readdir").mockImplementation(async (...args: Parameters<typeof fs.readdir>) => {
    const result = await originalRead(...args);
    if (args[0] === directory && !replaced) {
      replaced = true;
      await rename(directory, `${directory}-retained`);
      await mkdir(directory);
      await writeFile(join(directory, name), original);
    }
    return result;
  });
  try {
    await expect(store.get(id)).rejects.toThrow();
    expect(replaced).toBe(true);
    expect(await readFile(join(`${directory}-retained`, name))).toEqual(original);
    expect(await readFile(join(directory, name))).toEqual(original);
  } finally { inspect.mockRestore(); }
});
it("refuses recovery admission lost during actual native aggregate publication without changing original bytes", async()=>{
 const {root,store,state}=await setup(),control=new AbortController(),entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 const path=join(root,"creation-sessions-v2",recordFileName(id)),before=await readFile(path);
 const admission={signal:control.signal,verify:async()=>{entered.resolve();await release.promise;control.signal.throwIfAborted();}};
 const original=store.save({...state,revision:1},0,admission);void original.catch(()=>{});await entered.promise;
 control.abort(Error("original owner lost"));release.resolve();await expect(original).rejects.toThrow();
 expect(await readFile(path)).toEqual(before);expect(await store.getDocument(id,0)).toEqual(state.document);
});
it("refuses expired recovery admission before a new document and permits the same authorized commit",async()=>{
 const {root,store,state}=await setup(),control=new AbortController();control.abort(Error("owner expired"));
 const next={...state,revision:1,document:{...state.document,revision:1}};
 await expect(store.save(next,0,{signal:control.signal,verify:async()=>{control.signal.throwIfAborted();}})).rejects.toThrow();
 expect(await readdir(join(root,"creation-documents-v2"))).not.toContain(recordFileName(`${id}:1`));
 expect(await store.get(id)).toEqual(state);
 expect(await store.save(next,0,{signal:new AbortController().signal,verify:async()=>{}})).toBe(true);
});
it("resumes review and policy in another store instance and serializes CAS", async () => {
  const { root, store, service } = await setup();
  await service.submitReview({
    task_session_id: id,
    expected_revision: 0,
    operation_id: "review",
    stage: "brief",
    document_revision: 0,
    artifacts: [],
    summary: "Ready"
  });
  const saved = (await store.get(id))!;
  const other = new FileCreationSessionStore(root);
  expect(await other.get(id)).toEqual(saved);
  const next = {
    ...saved,
    revision: 2
  };
  expect((await Promise.all([store.save(next, 1), other.save(next, 1)])).sort()).toEqual([false, true]);
});
it("restores exact audio contents and locks through undo and redo after restart", async () => {
  const { root, service, store } = await setup();
  const track: CreationAudioTrack = {
    id: "voice", role: "source", locked: false,
    clips: [{
      id: "voice_clip", artifact: { id: "local_video", revision: 0 },
      start_frame: 30, duration_frames: 150, source_in_frame: 20, gain: 0.5,
    }],
  };
  const command = (revision: number, operation_id: string) => ({
    task_session_id: id, expected_revision: revision, operation_id,
  });
  await service.edit({
    ...command(0, "add-sound"),
    edit: { type: "upsert_audio_track", expected_revision: 0, track },
  });
  await service.edit({
    ...command(1, "lock-sound"),
    edit: { type: "set_audio_lock", expected_revision: 1, track_id: "voice", locked: true },
  });
  const lockedSnapshot = await store.getDocument(id, 2);
  await service.edit({
    ...command(2, "unlock-sound"),
    edit: { type: "set_audio_lock", expected_revision: 2, track_id: "voice", locked: false },
  });
  await service.edit({
    ...command(3, "lower-sound"),
    edit: {
      type: "upsert_audio_track", expected_revision: 3,
      track: { ...track, clips: [{ ...track.clips[0]!, gain: 0.25 }] },
    },
  });
  const restoredStore = new FileCreationSessionStore(root);
  const restarted = new CreationSessionService({
    store: restoredStore, clock: { now: () => new Date("2026-09-07T01:00:00.000Z") },
  });
  for (const [expectedRevision, action, locked, gain] of [
    [4, "undo", false, 0.5],
    [5, "undo", true, 0.5],
    [6, "redo", false, 0.5],
    [7, "redo", false, 0.25],
  ] as const) {
    await restarted[action](command(expectedRevision, `${action}-${expectedRevision}`));
    const current = (await restarted.get(id))!;
    expect(current.document.revision).toBe(expectedRevision + 1);
    expect(requireVideoCreationDocument(current.document).audio_tracks).toEqual([{
      ...track, locked, clips: [{ ...track.clips[0]!, gain }],
    }]);
    expect(current.document.artifacts).toEqual(lockedSnapshot!.artifacts);
    expect(requireVideoCreationDocument(current.document).timeline).toEqual(requireVideoCreationDocument(lockedSnapshot!).timeline);
  }
  expect(await restoredStore.getDocument(id, 2)).toEqual(lockedSnapshot);
  expect(requireVideoCreationDocument(lockedSnapshot!).audio_tracks[0]).toMatchObject({ locked: true, clips: [{ gain: 0.5 }] });
});
it("keeps history over 1MiB in separate snapshots and supports undo", async () => {
  const { store, service } = await setup();
  for (let i = 0; i < 7; i++) {
    await service.edit({
      task_session_id: id,
      expected_revision: i,
      operation_id: `edit-${i}`,
      edit: {
        type: "set_caption",
        expected_revision: i,
        shot_id: "shot_3",
        caption: String(i) + "x".repeat(180000)
      }
    });
  }
  await service.undo({
    task_session_id: id,
    expected_revision: 7,
    operation_id: "undo"
  });
  const state = (await store.get(id))!;
  expect(state.document.revision).toBe(8);
  expect(requireVideoCreationDocument(state.document).shots[2]!.caption?.[0]).toBe("5");
  expect(state.undo_stack.every(Number.isInteger)).toBe(true);
  const history = await Promise.all(Array.from({ length: 8 }, (_, revision) => store.getDocument(id, revision)));
  expect(history.reduce((bytes, document) => bytes + Buffer.byteLength(JSON.stringify(document)), 0)).toBeGreaterThan(1048576);
});
it("hides and replaces orphan snapshots while keeping committed snapshots immutable", async () => {
  const { root, store, state } = await setup();
  const orphan = videoCreationDocumentSchema.parse({
    ...state.document,
    revision: 1,
    brief: {
      ...state.document.brief,
      title: "orphan"
    }
  });
  await writeAgentRecord(root, "creation-documents-v2", `${id}:1`, {
    task_session_id: id,
    document: orphan
  });
  expect(await store.getDocument(id, 1)).toBeUndefined();
  const next = {
    ...state,
    revision: 1,
    document: {
      ...orphan,
      brief: {
        ...orphan.brief,
        title: "retry"
      }
    }
  };
  expect(await store.save(next, 0)).toBe(true);
  expect((await store.getDocument(id, 1))?.brief.title).toBe("retry");
  await expect(store.save({
    ...next,
    revision: 2,
    document: orphan
  }, 1)).rejects.toThrow();
  expect(await store.getDocument(id, 0)).toEqual(state.document);
});
it("isolates input before awaits, rejects corrupt state and leaves external symlink target untouched", async () => {
  const { root, store, state } = await setup();
  const next = {
    ...state,
    revision: 1
  };
  const saving = store.save(next, 0);
  next.document.brief.title = "caller mutation";
  expect(await saving).toBe(true);
  expect((await store.get(id))?.document.brief.title).toBe("Silent film");
  const path = join(root, "creation-sessions-v2", recordFileName(id));
  await writeFile(path, "corrupt");
  await expect(store.save({
    ...state,
    revision: 2
  }, 1)).rejects.toThrow();
  const outside = join(root, "source.txt");
  await writeFile(outside, "source");
  await symlink(outside, path);
  await expect(store.get(id)).rejects.toThrow();
  expect(await readFile(outside, "utf8")).toBe("source");
});
it("recovers interrupted guarded writes without discarding current state", async () => {
  const { root, store, state } = await setup();
  await writeFile(join(root, "creation-sessions-v2", "interrupted.tmp"), "partial");
  expect((await recoverInterruptedAgentStoreWrites(root)).quarantined).toBe(1);
  expect(await store.get(id)).toEqual(state);
});
it("isolates unknown recovery links once without following them or moving prior isolation", async () => {
  const { root, store, state } = await setup();
  const directory = join(root, "creation-sessions-v2");
  const outside = join(root, "original-source.txt");
  await writeFile(outside, "original-source");
  await symlink(outside, join(directory, "unknown-link"));
  await symlink(outside, join(directory, "previous.bad"));
  await writeFile(join(directory, "unknown.lease"), "retained-lease");
  const lock = await lstat(join(directory, "record-namespace.lock"));
  expect((await recoverInterruptedAgentStoreWrites(root)).quarantined).toBe(2);
  expect((await recoverInterruptedAgentStoreWrites(root)).quarantined).toBe(0);
  expect(await readFile(outside, "utf8")).toBe("original-source");
  expect((await lstat(join(directory, "previous.bad"))).isSymbolicLink()).toBe(true);
  expect((await lstat(join(directory, "record-namespace.lock"))).ino).toBe(lock.ino);
  const entries = await readdir(directory);
  const isolated = entries.find(name => name.startsWith("unknown-link.") && name.endsWith(".bad"));
  expect(isolated).toBeDefined();
  expect((await lstat(join(directory, isolated!))).isSymbolicLink()).toBe(true);
  expect(await store.get(id)).toEqual(state);
});
it("never recreates a quarantined session as absent", async () => {
  const { root, store, state } = await setup();
  await writeFile(join(root, "creation-sessions-v2", recordFileName(id)), "corrupt");
  await expect(store.get(id)).rejects.toThrow();
  await expect(store.save(state, null)).rejects.toThrow();
});
it("rejects oversize writes explicitly while retaining accepted history and source files", async () => {
  const { root, store, service, state } = await setup();
  const legacy = join(root, "legacy-source.txt");
  await writeFile(legacy, "untouched");
  await expect(service.edit({
    task_session_id: id,
    expected_revision: 0,
    operation_id: "oversize",
    edit: {
      type: "set_caption",
      expected_revision: 0,
      shot_id: "shot_3",
      caption: "x".repeat(1100000)
    }
  })).rejects.toThrow();
  expect(await store.get(id)).toEqual(state);
  expect(await store.getDocument(id, 0)).toEqual(state.document);
  expect(await readFile(legacy, "utf8")).toBe("untouched");
});

it("restarts paid unknown operations using the original receipt without new submission", async () => {
  const { root, store } = await setup();
  let submissions = 0;
  const lookups: unknown[] = [];
  const port: CreationOperationPort = {
    id: "provider", supports_idempotency_lookup: false,
    submit: async () => { submissions++; return { status: "running", provider_receipt: "durable-receipt" }; },
    lookup: async key => { lookups.push(key); return { status: "succeeded", provider_receipt: "durable-receipt", artifacts: [], actual_cost_microunits: 42 }; }
  };
  const authorization = { resolve: async () => ({ scope: "global" as const, capabilities: ["image.generate"], input_revision: 0, approved_plan_revision: null, max_calls: 1, max_cost_microunits: 50 }) };
  const clock = { now: () => new Date("2026-09-07T00:00:00.000Z") };
  const operations = new CreationOperationService({ store, port, authorization, clock });
  const command = { task_session_id: id, operation_id: "paid-operation", expected_revision: 0 };
  await operations.prepare({ ...command, stage: "brief", document_revision: 0, input_revision: 0, input_digest: "a".repeat(64), capability: "image.generate", resource_versions: creationFixture().resource_bindings, estimated_cost: { kind: "unknown" } });
  await operations.execute({ ...command, expected_revision: 1 });
  const other = new FileCreationSessionStore(root);
  const restarted = new CreationOperationService({ store: other, port, authorization, clock });
  const recovered = await restarted.recover({ ...command, expected_revision: (await other.get(id))!.revision });
  expect(recovered).toMatchObject({ status: "succeeded", provider_receipt: "durable-receipt", estimated_cost: { kind: "unknown" }, observed_cost_microunits: 42 });
  expect(lookups).toEqual([{ provider_receipt: "durable-receipt" }]);
  expect(submissions).toBe(1);
  expect((await new FileCreationSessionStore(root).get(id))!.operations[0]).toEqual(recovered);
});

it("persists composition edits and restores their exact fields with undo/redo after restart", async () => {
  const { root, service } = await setup();
  const initial = (await service.get(id))!;
  const document = structuredClone(initial.document); document.revision = 1;
  requireVideoCreationDocument(document).shots[0]!.caption = "一素：中文 <&> 🎬";
  requireVideoCreationDocument(document).shots[0]!.caption_timing = { start_frame: 10, duration_frames: 170 };
  requireVideoCreationDocument(document).shots[0]!.visual_requirement = { motion: "required", description: "推进" };
  requireVideoCreationDocument(document).shots[0]!.visual_motion = { kind: "image_pan_zoom", interpolation: "linear", from: { center_x: 0.5, center_y: 0.5, zoom: 1 }, to: { center_x: 0.5, center_y: 0.5, zoom: 2 } };
  requireVideoCreationDocument(document).timeline.transitions = [{ id: "fade", kind: "crossfade", left_clip_id: "clip_1", right_clip_id: "clip_2", duration_frames: 5 }];
  requireVideoCreationDocument(document).audio_tracks = [
    { id: "voice", role: "narration", locked: false, clips: [{ id: "voice_clip", artifact: { id: "local_video", revision: 0 }, start_frame: 10, duration_frames: 100, source_in_frame: 5, gain: 1 }] },
    { id: "music", role: "music", locked: true, clips: [{ id: "music_clip", artifact: { id: "local_video", revision: 0 }, start_frame: 0, duration_frames: 600, source_in_frame: 0, gain: 0.5, fade_in_frames: 10, fade_out_frames: 20, gain_envelope: [{ frame: 0, gain: 0.5 }, { frame: 600, gain: 1 }] }], ducking: { source_track_ids: ["voice"], ranges: [{ start_frame: 5, duration_frames: 110 }], gain: 0.25, attack_frames: 5, release_frames: 5 } },
  ];
  const command = (revision: number, operation_id: string) => ({ task_session_id: id, expected_revision: revision, operation_id });
  await service.reviseDocument({ ...command(0, "author"), document });
  await service.edit({ ...command(1, "retime-caption"), edit: { type: "set_caption_timing", expected_revision: 1, shot_id: "shot_1", timing: { start_frame: 20, duration_frames: 160 } } });
  const restarted = new CreationSessionService({ store: new FileCreationSessionStore(root), clock: { now: () => new Date("2026-09-07T01:00:00Z") } });
  expect(requireVideoCreationDocument((await restarted.get(id))!.document).shots[0]!.caption_timing).toEqual({ start_frame: 20, duration_frames: 160 });
  await restarted.undo(command(2, "undo"));
  expect((await restarted.get(id))!.document).toEqual({ ...document, revision: 3 });
  await restarted.redo(command(3, "redo"));
  const restored = (await restarted.get(id))!.document;
  expect(restored).toEqual({ ...document, revision: 4, shots: requireVideoCreationDocument(document).shots.map((shot, i) => i === 0 ? { ...shot, caption_timing: { start_frame: 20, duration_frames: 160 } } : shot) });
  expect(await new FileCreationSessionStore(root).getDocument(id, 1)).toEqual(document);
});
