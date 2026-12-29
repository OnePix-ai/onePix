import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { resourceOperationSchema, resourceRefSchema, type ResourceDefaultBinding, type ResourceRevisionMetadata, type ResourceScope } from "@onepix/domain";
import { type ResourceCommitContext, type ResourceOwnedState, type ResourceOwnerCommit } from "@onepix/application";
import {
  FileResourceCatalog,
  FileResourceOwnerRepository,
  resourceContentDigest,
  resourceOwnerCommandDigest,
} from "../src/resource-owner-store.js";
import { FileResourceCommitStore, readResourceRecord, resourceHash } from "../src/resource-commit-store.js";
import { canonicalAgentJson, recordFileName } from "../src/agent-record-file.js";
import { FileResourceIntentAdmissionStore } from "../src/resource-admission-store.js";
import * as atomic from "../src/atomic-json.js";

const roots: string[] = [];
const workers = new Set<ChildProcess>();
async function stopWorker(worker: ChildProcess) {
  if (worker.exitCode !== null || worker.signalCode !== null) return;
  const exited = once(worker, "exit"); worker.kill("SIGKILL"); await exited;
}
afterEach(async () => { await Promise.all([...workers].map(stopWorker)); workers.clear(); await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function newRoot() { const root = await mkdtemp(join(tmpdir(), "onepix-resource-store-")); roots.push(root); return root; }
function startWorker(mode: string, root: string, input: string) {
  const worker = fork(new URL("./fixtures/resource-writer.mts", import.meta.url), [mode, root, input], { execArgv: ["--import", join(process.cwd(), "scripts/register-typescript-relative-loader.mjs")], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  workers.add(worker); return worker;
}
function workerMessage(worker: ChildProcess, matches: (message: unknown) => boolean): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let stderr = ""; const onData = (chunk: Buffer) => { stderr += chunk.toString(); };
    const finish = (error?: Error, value?: unknown) => { clearTimeout(timer); worker.off("message", onMessage); worker.off("error", onError); worker.off("exit", onExit); worker.stderr?.off("data", onData); if (error) reject(error); else resolve(value); };
    const onMessage = (value: unknown) => { if (matches(value)) finish(undefined, value); };
    const onError = (error: Error) => finish(error);
    const onExit = () => finish(new Error(`Worker exited before its result: ${stderr}`));
    const timer = setTimeout(() => finish(new Error(`Worker timed out: ${stderr}`)), 20_000);
    worker.on("message", onMessage); worker.once("error", onError); worker.once("exit", onExit); worker.stderr?.on("data", onData);
  });
}
const hasResult = (message: unknown) => typeof message === "object" && message !== null && "result" in message;
const body = z.object({ text: z.string().min(1) }).strict();
type Body = z.infer<typeof body>;
const global = { kind: "global" } as const;
const identity = { id: "style.pace", kind: "style", scope: global } as const;
const timestamp = "2026-09-07T00:00:00Z";
function owner(root: string) {
  return new FileResourceOwnerRepository({ root, kind: "style", body, isSystemId: (_kind: string, id: string) => id === "style.system" });
}
function catalog(root: string) {
  return new FileResourceCatalog({ root, describe: (value: { metadata: ResourceRevisionMetadata; state: ResourceOwnedState; defaults: readonly ResourceDefaultBinding[] }) => ({ ...value.metadata, state_revision: value.state.state_revision, status: value.state.status, default_bindings: [...value.defaults], system_protected: false, allowed_operations: [...resourceOperationSchema.options], restrictions: [] }) });
}
function create(text = "short sentences", id: string = identity.id, kind: ResourceRevisionMetadata["ref"]["kind"] = identity.kind): ResourceOwnerCommit<Body> {
  const content = { metadata: { schema_version: 1 as const, ref: { ...identity, id, kind, revision: 0, digest: "0".repeat(64) }, name: "Pace", summary: "Narration preference", applicability: { stages: [], tags: [], languages: [], condition: "General videos" }, origin: "agent" as const, dependencies: [], created_at: timestamp, updated_at: timestamp }, body: { text } };
  content.metadata.ref.digest = resourceContentDigest(content);
  const ref = content.metadata.ref;
  return { schema_version: 1, action: "create", primary: { kind: "content", expected_revision: null, expected_state_revision: null, content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "not_required", ref, issues: [] } } } }, default_changes: [] };
}
function context(command: ResourceOwnerCommit<Body>, id: string, task_scope: ResourceScope = global): ResourceCommitContext {
  const base = { actor: "agent" as const, task_scope, allow_global: true, allow_global_write: true, timestamp, operation_id: `resource_operation_${id}` };
  return { ...base, command_digest: resourceOwnerCommandDigest(command, base) };
}
function rehash(command: ResourceOwnerCommit<Body>) {
  if (command.primary?.kind !== "content") throw new Error("fixture requires content");
  command.primary.content.metadata.ref.digest = resourceContentDigest(command.primary.content);
  return command;
}
function trashCommand(command: ResourceOwnerCommit<Body>): ResourceOwnerCommit<Body> {
  const state = command.primary!.state;
  return { schema_version: 1, action: "trash", primary: { kind: "state", expected_revision: state.ref.revision, expected_state_revision: state.state_revision, state: { ...state, state_revision: state.state_revision + 1, status: { ...state.status, lifecycle: "trashed", requested_enabled: false, effective_ref: null } } }, default_changes: [] };
}
function revised(command: ResourceOwnerCommit<Body>, text: string): ResourceOwnerCommit<Body> {
  if (command.primary?.kind !== "content") throw new Error("fixture requires content");
  const prior = command.primary; const content = structuredClone(prior.content);
  content.body.text = text; content.metadata.ref.revision++; content.metadata.ref.digest = resourceContentDigest(content);
  const ref = content.metadata.ref;
  return { schema_version: 1, action: "update", primary: { kind: "content", expected_revision: prior.state.ref.revision, expected_state_revision: prior.state.state_revision, content, state: { ref, state_revision: prior.state.state_revision + 1, status: { lifecycle: "live", requested_enabled: true, effective_ref: ref, validation: { state: "passed", ref, issues: [] }, projection: { state: "not_required", ref, issues: [] } } } }, default_changes: [] };
}

describe("typed durable resource ownership", () => {
  it("keeps the existing catalog, knowledge, defaults and intent after removing memory", async () => {
    const root = await newRoot();
    const options = { root, kind: "knowledge" as const, body, isSystemId: () => false };
    const knowledge = new FileResourceOwnerRepository(options);
    const admissions = new FileResourceIntentAdmissionStore(options);
    const saved = create("Reusable guidance", "knowledge.guide", "knowledge");
    const access = context(saved, "save_guide");
    if (saved.primary?.kind !== "content") throw Error("Expected owned knowledge fixture");
    const { content, state } = saved.primary;
    const ref = state.ref;
    const put = async (namespace: string, key: string, value: unknown) => {
      const directory = join(root, namespace);
      await mkdir(directory, { recursive: true });
      const path = join(directory, recordFileName(key));
      await writeFile(path, canonicalAgentJson(value));
      return path;
    };
    const admission = { schema_version: 1, operation_id: access.operation_id, actor: access.actor,
      task_scope: global, intent_digest: "a".repeat(64), reason: "Save reusable guidance", command_digest: access.command_digest,
      command: saved, admitted_at: timestamp };
    await put("resource-knowledge-intents-v1", access.operation_id, { admission, digest: resourceHash(admission) });
    await put("resource-knowledge-revisions-v1", canonicalAgentJson(ref), content);
    const slot = { kind: "knowledge", scope: global, purpose: "creation" } as const;
    const defaultBinding = { ...slot, schema_version: 1, revision: 0, target: ref, updated_at: timestamp };
    const commit = { schema_version: 1, catalog_revision: 1, previous_digest: null, actor: access.actor,
      task_scope: global, primary: { metadata: content.metadata, state }, default_bindings: [defaultBinding],
      receipt: { schema_version: 1, catalog_revision: 1, operation_id: access.operation_id, command_digest: access.command_digest,
        action: "create", resource_ref: ref, state_revision: 0, default_bindings: [defaultBinding], committed_at: timestamp,
        result: { saved: true, live: true, validation: "passed", projection: "not_required", enabled: true } } };
    const digest = resourceHash(commit);
    await put("resource-commits-v1", "commit:1", { ...commit, digest });
    const memoryRef = { ...ref, id: "memory.preference", kind: "memory" };
    const retired = { ...commit, catalog_revision: 2, previous_digest: digest,
      primary: { metadata: { ...content.metadata, ref: memoryRef }, state: { ...state, ref: memoryRef,
        status: { ...state.status, effective_ref: memoryRef, validation: { ...state.status.validation, ref: memoryRef }, projection: { ...state.status.projection, ref: memoryRef } } } },
      default_bindings: [], receipt: { ...commit.receipt, catalog_revision: 2, operation_id: "resource_operation_retired",
        resource_ref: memoryRef, default_bindings: [] } };
    const retiredDigest = resourceHash(retired);
    const retiredPath = await put("resource-commits-v1", "commit:2", { ...retired, digest: retiredDigest });
    const retiredDefault = { ...defaultBinding, kind: "memory", target: memoryRef };
    const retiredDefaults = { schema_version: 1, catalog_revision: 3, previous_digest: retiredDigest, actor: access.actor,
      task_scope: global, default_bindings: [retiredDefault], receipt: { schema_version: 1, catalog_revision: 3,
        operation_id: "resource_operation_retired_default", command_digest: access.command_digest, action: "set_default",
        default_bindings: [retiredDefault], committed_at: timestamp, result: { saved: true } } };
    const retiredDefaultDigest = resourceHash(retiredDefaults);
    await put("resource-commits-v1", "commit:3", { ...retiredDefaults, digest: retiredDefaultDigest });

    const existingCatalog = catalog(root);
    const commits = new FileResourceCommitStore(root);
    expect(await commits.readSnapshot()).toMatchObject({ revision: 3, digest: retiredDefaultDigest, commits: [{ catalog_revision: 1 }] });
    expect(await admissions.readOriginal(access, access.operation_id)).toEqual({ status: "ok", value: admission });
    expect(await knowledge.readRevision(access, ref)).toMatchObject({ status: "ok", value: { body: { text: "Reusable guidance" } } });
    expect(await existingCatalog.getDefault(access, slot)).toEqual({ status: "ok", value: defaultBinding });
    expect(await existingCatalog.list(access, { scope: global, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 64 })).toMatchObject({
      status: "ok", value: { total_count: 1, items: [{ ref }] },
    });
    expect(await existingCatalog.changes(access, { scope: global, after_revision: 1, limit: 64 })).toMatchObject({ status: "ok", value: { through_revision: 3, items: [] } });
    const next = revised(saved, "Updated guidance");
    const reuse = context(next, "retired");
    expect(await knowledge.lookupOperation(reuse, reuse.operation_id, reuse.command_digest)).toEqual({ status: "conflict" });
    expect(await knowledge.commit(reuse, next)).toMatchObject({ status: "error", error: { code: "operation_conflict" } });
    expect(await knowledge.commit(context(next, "update_guide"), next)).toMatchObject({ status: "ok", value: { catalog_revision: 4 } });
    expect(await existingCatalog.changes(access, { scope: global, after_revision: 2, limit: 64 })).toMatchObject({ status: "ok", value: { through_revision: 4, items: [{ catalog_revision: 4 }] } });
    expect(await readFile(retiredPath, "utf8")).toBe(canonicalAgentJson({ ...retired, digest: retiredDigest }));
    expect((await readdir(root)).sort()).toEqual(["resource-commits-v1", "resource-knowledge-intents-v1", "resource-knowledge-revisions-v1"]);

    for (const revision of [3, 4]) await rm(join(root, "resource-commits-v1", recordFileName(`commit:${revision}`)));
    await writeFile(retiredPath, canonicalAgentJson({ ...retired, digest: "0".repeat(64) }));
    await expect(commits.readSnapshot()).rejects.toThrow();
    const mixed = { ...retired, default_bindings: [defaultBinding], receipt: { ...retired.receipt, default_bindings: [defaultBinding] } };
    await writeFile(retiredPath, canonicalAgentJson({ ...mixed, digest: resourceHash(mixed) }));
    await expect(commits.readSnapshot()).rejects.toThrow();
  });

  it("reads an absent catalog and revision without creating a root or namespace", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "onepix-resource-read-missing-"));
    for (const root of [fixture, join(fixture, "missing")]) {
      expect(await new FileResourceCommitStore(root).readSnapshot()).toEqual({ revision: 0, digest: null, commits: [], current: new Map(), defaults: new Map(), operationIds: new Set() });
      expect(await readResourceRecord(root, "resource-style-revisions-v1", "absent", value => value)).toBeUndefined();
      await expect(lstat(join(root, "resource-commits-v1"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(lstat(join(root, "resource-style-revisions-v1"))).rejects.toMatchObject({ code: "ENOENT" });
      if (root !== fixture) await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("reads actual catalog and revision bytes without durable directory setup and observes the next commit", async () => {
    const root = await mkdtemp(join(tmpdir(), "onepix-resource-read-fresh-")), initial = create("original");
    expect((await owner(root).commit(context(initial, "original"), initial)).status).toBe("ok");
    const ensure = vi.spyOn(atomic, "ensureTasksRoot"), sync = vi.spyOn(atomic.DirectoryGuard.prototype, "sync");
    try {
      expect((await new FileResourceCommitStore(root).readSnapshot()).revision).toBe(1);
      expect(await owner(root).get(context(initial, "reader"), identity)).toMatchObject({ status: "ok", value: { content: { body: { text: "original" } } } });
      expect(await owner(root).readRevision(context(initial, "reader"), initial.primary!.state.ref)).toMatchObject({ status: "ok", value: { body: { text: "original" } } });
      expect(ensure).not.toHaveBeenCalled(); expect(sync).not.toHaveBeenCalled();
    } finally { ensure.mockRestore(); sync.mockRestore(); }
    const next = revised(initial, "changed");
    expect((await owner(root).commit(context(next, "changed"), next)).status).toBe("ok");
    expect((await new FileResourceCommitStore(root).readSnapshot()).revision).toBe(2);
    expect(await owner(root).get(context(next, "reader"), identity)).toMatchObject({ status: "ok", value: { content: { body: { text: "changed" } } } });
    expect(await owner(root).readRevision(context(initial, "reader"), initial.primary!.state.ref)).toMatchObject({ status: "ok", value: { body: { text: "original" } } });
  });

  it.each(["root", "namespace"] as const)("rejects a resource catalog %s replacement after the actual directory lookup", async boundary => {
    const root = await mkdtemp(join(tmpdir(), "onepix-resource-read-swap-"));
    const foreign = await mkdtemp(join(tmpdir(), "onepix-resource-read-foreign-"));
    const first = create("original"), second = create("foreign");
    expect((await owner(root).commit(context(first, "original"), first)).status).toBe("ok");
    expect((await owner(foreign).commit(context(second, "foreign"), second)).status).toBe("ok");
    const name = "resource-commits-v1", directory = join(root, name), foreignDirectory = join(foreign, name);
    const names = (await readdir(foreignDirectory)).sort();
    const files = await Promise.all(names.map(async name => ({ name, bytes: await readFile(join(foreignDirectory, name)) })));
    const lookupRoot = atomic.getExistingTasksRoot, lookupTask = atomic.getExistingTaskDirectory;
    let replaced = false;
    const observer = boundary === "root"
      ? vi.spyOn(atomic, "getExistingTasksRoot").mockImplementation(async path => {
        const reference = await lookupRoot(path);
        if (path === root && !replaced) { replaced = true; await rename(root, root + "-retained"); await rename(foreign, root); }
        return reference;
      })
      : vi.spyOn(atomic, "getExistingTaskDirectory").mockImplementation(async (...args) => {
        const reference = await lookupTask(...args);
        if (args[0] === root && args[1] === name && !replaced) { replaced = true; await rename(directory, join(root, "retained")); await rename(foreignDirectory, directory); }
        return reference;
      });
    try {
      await expect(new FileResourceCommitStore(root).readSnapshot()).rejects.toThrow();
      expect(replaced).toBe(true);
      expect((await readdir(directory)).sort()).toEqual(names);
      for (const file of files) expect(await readFile(join(directory, file.name))).toEqual(file.bytes);
    } finally { observer.mockRestore(); }
  });

  it("reads the last committed preview of an exact historical version after a candidate fails and is trashed", async () => {
    const root = await newRoot(); const initial = create("original visual rules");
    initial.primary!.state.status.projection = { state: "pending", ref: initial.primary!.state.ref, issues: [] };
    initial.primary!.state.status.effective_ref = null;
    expect((await owner(root).commit(context(initial, "save"), initial)).status).toBe("ok");
    const manifest = resourceRefSchema.parse({ schema_version: 1, task_id: `task_${"a".repeat(26)}`, id: `res_${"a".repeat(26)}`, digest: "a".repeat(64) });
    const ready: ResourceOwnerCommit<Body> = {
      schema_version: 1, action: "rebuild_projection", default_changes: [],
      primary: { kind: "state", expected_revision: 0, expected_state_revision: 0, state: {
        ...initial.primary!.state, state_revision: 1,
        status: { ...initial.primary!.state.status, effective_ref: initial.primary!.state.ref,
          projection: { state: "ready", ref: initial.primary!.state.ref, issues: [], manifest_ref: manifest } }
      } }
    };
    expect((await owner(root).commit(context(ready, "preview"), ready)).status).toBe("ok");
    const candidate = revised(initial, "invalid new rules");
    if (candidate.primary?.kind !== "content") throw new Error("fixture requires content");
    const failed: ResourceOwnerCommit<Body> = { ...candidate, primary: { ...candidate.primary, expected_state_revision: 1,
      state: { ...candidate.primary.state, state_revision: 2, status: { ...candidate.primary.state.status,
        validation: { state: "failed", ref: candidate.primary.state.ref, issues: ["Missing font"] },
        projection: { state: "pending", ref: candidate.primary.state.ref, issues: [] }, effective_ref: initial.primary!.state.ref } }
    } };
    expect((await owner(root).commit(context(failed, "edit"), failed)).status).toBe("ok");
    expect(await owner(root).get(context(initial, "current"), identity)).toMatchObject({ status: "ok", value: {
      content: { body: { text: "invalid new rules" } }, state: { status: { validation: { state: "failed" }, effective_ref: initial.primary!.state.ref } }
    } });
    const trash = trashCommand(failed);
    expect((await owner(root).commit(context(trash, "trash"), trash)).status).toBe("ok");
    const history = await owner(root).readVersion(context(initial, "history"), initial.primary!.state.ref);
    expect(history).toMatchObject({ status: "ok", value: { content: { body: { text: "original visual rules" } }, recorded_state: {
      state_revision: 1, status: { validation: { state: "passed" }, projection: { state: "ready", manifest_ref: manifest } }
    } } });
    expect(await owner(root).readVersion(context(initial, "trashed"), failed.primary!.state.ref)).toMatchObject({ status: "ok", value: {
      recorded_state: { state_revision: 3, status: { lifecycle: "trashed", effective_ref: null } }
    } });
    if (history.status !== "ok" || !history.value) throw new Error("Missing historical version");
    history.value.recorded_state.status.projection.issues.push("Caller mutation");
    expect(await owner(root).readVersion(context(initial, "restart"), initial.primary!.state.ref)).toMatchObject({ status: "ok", value: {
      recorded_state: { status: { projection: { issues: [], manifest_ref: manifest } } }
    } });
    expect(await owner(root).findUsableRevision(context(initial, "eligibility"), identity, 3)).toEqual({ status: "ok", value: undefined });
  });

  it("rejects forged or inaccessible version references and returns latest failed revalidation instead of the original pass", async () => {
    const root = await newRoot(); const initial = create(); const ref = initial.primary!.state.ref;
    expect((await owner(root).commit(context(initial, "save"), initial)).status).toBe("ok");
    const failed: ResourceOwnerCommit<Body> = { schema_version: 1, action: "validate", default_changes: [], primary: {
      kind: "state", expected_revision: 0, expected_state_revision: 0, state: { ...initial.primary!.state, state_revision: 1,
        status: { ...initial.primary!.state.status, effective_ref: null, validation: { state: "failed", ref, issues: ["Source is unavailable"] } } }
    } };
    expect((await owner(root).commit(context(failed, "validate"), failed)).status).toBe("ok");
    const access = context(initial, "read");
    expect(await owner(root).readVersion(access, ref)).toMatchObject({ status: "ok", value: { recorded_state: {
      state_revision: 1, status: { effective_ref: null, validation: { state: "failed", issues: ["Source is unavailable"] } }
    } } });
    expect(await owner(root).readVersion(access, { ...ref, digest: "f".repeat(64) })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
    expect(await owner(root).readVersion(access, { ...ref, revision: 99 })).toEqual({ status: "ok", value: undefined });
    expect(await owner(root).readVersion(access, { ...ref, scope: { kind: "project", project_id: `project_${"b".repeat(26)}` } })).toMatchObject({ status: "error", error: { code: "scope_denied" } });
    const directory = join(root, "resource-style-revisions-v1");
    const path = join(directory, (await readdir(directory)).find(name => name.endsWith(".json"))!);
    const corrupt = JSON.parse(await readFile(path, "utf8")); corrupt.body.text = "Changed original bytes"; await writeFile(path, JSON.stringify(corrupt));
    expect(await owner(root).readVersion(access, ref)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  });

  it("resolves ready history independently of enablement and rejects stale readiness snapshots", async () => {
    const root = await newRoot();
    const initial = create();
    initial.primary!.state.status.requested_enabled = false;
    initial.primary!.state.status.effective_ref = null;
    expect((await owner(root).commit(context(initial, "ready_disabled"), initial)).status).toBe("ok");
    const candidate = revised(initial, "failed candidate");
    candidate.primary!.state.status.validation = { state: "failed", ref: candidate.primary!.state.ref, issues: ["invalid candidate"] };
    candidate.primary!.state.status.effective_ref = null;
    expect((await owner(root).commit(context(candidate, "failed_candidate"), candidate)).status).toBe("ok");
    const access = context(initial, "resolve");
    expect(await owner(root).findUsableRevision(access, identity, 1)).toEqual({ status: "ok", value: initial.primary!.state.ref });
    expect(await owner(root).findUsableRevision(access, identity, 0)).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
    const enabled: ResourceOwnerCommit<Body> = {
      schema_version: 1, action: "set_enabled", default_changes: [],
      primary: { kind: "state", expected_revision: 1, expected_state_revision: 1, state: {
        ...candidate.primary!.state, state_revision: 2,
        status: { ...candidate.primary!.state.status, requested_enabled: true, effective_ref: initial.primary!.state.ref }
      } }
    };
    expect((await owner(root).commit(context(enabled, "enable_ready_history"), enabled)).status).toBe("ok");
  });

  it("does not revive an earlier pass after the same revision failed revalidation", async () => {
    const root = await newRoot(); const initial = create();
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const failed: ResourceOwnerCommit<Body> = {
      schema_version: 1, action: "validate", default_changes: [],
      primary: { kind: "state", expected_revision: 0, expected_state_revision: 0, state: {
        ...initial.primary!.state, state_revision: 1,
        status: { ...initial.primary!.state.status, effective_ref: null, validation: { state: "failed", ref: initial.primary!.state.ref, issues: ["revalidation failed"] } }
      } }
    };
    expect((await owner(root).commit(context(failed, "revalidation_failed"), failed)).status).toBe("ok");
    expect(await owner(root).findUsableRevision(context(initial, "read"), identity, 1)).toEqual({ status: "ok", value: undefined });
    const proposed = revised(initial, "another failed candidate");
    const candidate: ResourceOwnerCommit<Body> = { ...proposed, primary: { ...proposed.primary!, expected_state_revision: 1, state: { ...proposed.primary!.state, state_revision: 2 } } };
    candidate.primary!.state.status.validation = { state: "failed", ref: candidate.primary!.state.ref, issues: ["invalid candidate"] };
    candidate.primary!.state.status.effective_ref = initial.primary!.state.ref;
    expect(await owner(root).commit(context(candidate, "stale_ready_evidence"), candidate)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  });

  it("commits exact typed bytes and replays after reconstructing the store", async () => {
    const root = await newRoot(); const repository = owner(root); const command = create(); const admission = context(command, "create");
    const result = await repository.commit(admission, command);
    expect(result.status).toBe("ok");
    const saved = await repository.get(admission, identity);
    expect(saved.status === "ok" && saved.value?.content.body.text).toBe("short sentences");
    expect(await owner(root).commit(admission, command)).toEqual(result);
    const changed = create("different content");
    const conflicting = await repository.commit(context(changed, "create"), changed);
    expect(conflicting.status === "error" && conflicting.error.code).toBe("operation_conflict");
    expect(await catalog(root).changes(admission, { scope: global, after_revision: 0, limit: 64 })).toMatchObject({ status: "ok", value: { catalog_revision: 1, items: [{ operation_id: admission.operation_id }] } });
  });

  it("lets one of two independent same-revision writers win without overwriting bytes", async () => {
    const root = await newRoot(); const left = create("left"); const right = create("right");
    const results = await Promise.all([owner(root).commit(context(left, "left"), left), owner(root).commit(context(right, "right"), right)]);
    expect(results.map((result) => result.status).sort()).toEqual(["error", "ok"]);
    expect(results.find((result) => result.status === "error")).toMatchObject({ error: { code: "revision_conflict" } });
    const value = await owner(root).get(context(left, "read"), identity);
    const expected = results[0]?.status === "ok" ? "left" : "right";
    expect(value.status === "ok" && value.value?.content.body.text).toBe(expected);
  });

  it("publishes trash and explicit default clearing together while retaining history", async () => {
    const root = await newRoot(); const repository = owner(root); const initial = create(); const access = context(initial, "initial");
    expect((await repository.commit(access, initial)).status).toBe("ok");
    const primary = initial.primary!;
    const slot = { scope: global, kind: "style" as const, purpose: "narration" };
    const setDefault: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot, expected_revision: null, target: primary.state.ref }] };
    expect((await repository.commit(context(setDefault, "default"), setDefault)).status).toBe("ok");
    const trash: ResourceOwnerCommit<Body> = { schema_version: 1, action: "trash", primary: { kind: "state", expected_revision: 0, expected_state_revision: 0, state: { ...primary.state, state_revision: 1, status: { ...primary.state.status, lifecycle: "trashed", requested_enabled: false, effective_ref: null } } }, default_changes: [] };
    expect(await repository.commit(context(trash, "blocked_trash"), trash)).toMatchObject({ status: "error", error: { code: "dependency_conflict" } });
    const clearAndTrash = { ...trash, default_changes: [{ slot, expected_revision: 0, target: null }] };
    const result = await repository.commit(context(clearAndTrash, "trash"), clearAndTrash);
    expect(result).toMatchObject({ status: "ok", value: { action: "trash", result: { live: false }, default_bindings: [{ revision: 1, target: null }] } });
    expect(await catalog(root).getDefault(access, slot)).toMatchObject({ status: "ok", value: { revision: 1, target: null } });
    expect(await repository.readRevision(access, primary.state.ref)).toMatchObject({ status: "ok", value: { body: { text: "short sentences" } } });
    expect(await repository.history(access, identity, { limit: 64 })).toMatchObject({ status: "ok", value: { total_count: 1, items: [primary.state.ref] } });
    expect(await owner(root).commit(context(clearAndTrash, "trash"), clearAndTrash)).toEqual(result);
  });

  it("keeps an accepted append replayable when acknowledgement fails", async () => {
    const root = await newRoot(); const command = create(); let bodyWrites = 0;
    const repository = new FileResourceOwnerRepository({ root, kind: "style", body, isSystemId: () => false, hooks: { afterBody: async () => { bodyWrites++; }, afterAppend: async () => { throw new Error("host interrupted after publication"); } } });
    const admission = context(command, "interrupted");
    expect(await repository.commit(admission, command)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
    expect(await owner(root).lookupOperation(admission, admission.operation_id, admission.command_digest)).toMatchObject({ status: "committed", receipt: { catalog_revision: 1 } });
    expect(await repository.commit(admission, command)).toMatchObject({ status: "ok", value: { catalog_revision: 1 } });
    expect(bodyWrites).toBe(1);
  });

  it("does not expose a body candidate until its commit exists", async () => {
    const root = await newRoot(); const command = create(); const admission = context(command, "before_append");
    const repository = new FileResourceOwnerRepository({ root, kind: "style", body, isSystemId: () => false, hooks: { beforeAppend: async () => { throw new Error("interrupted before commit"); } } });
    expect((await repository.commit(admission, command)).status).toBe("error");
    expect(await owner(root).get(admission, identity)).toEqual({ status: "ok", value: undefined });
    expect(await owner(root).readRevision(admission, command.primary!.state.ref)).toEqual({ status: "ok", value: undefined });
    expect(await owner(root).commit(admission, command)).toMatchObject({ status: "ok", value: { catalog_revision: 1 } });
  });

  it("snapshots mutable caller content before filesystem awaits", async () => {
    const root = await newRoot(); const command = create("original"); const admission = context(command, "snapshot");
    let announce!: () => void; let resume!: () => void;
    const paused = new Promise<void>((resolve) => { announce = resolve; }); const gate = new Promise<void>((resolve) => { resume = resolve; });
    const repository = new FileResourceOwnerRepository({ root, kind: "style", body, isSystemId: () => false, hooks: { afterBody: async () => { announce(); await gate; } } });
    const pending = repository.commit(admission, command); await paused;
    if (command.primary?.kind !== "content") throw new Error("fixture requires content");
    command.primary.content.body.text = "changed during await"; resume();
    expect((await pending).status).toBe("ok");
    expect(await owner(root).get(admission, identity)).toMatchObject({ status: "ok", value: { content: { body: { text: "original" } } } });
  });

  it("rejects protected IDs, other projects, forged origin and incorrect content digests", async () => {
    const root = await newRoot(); const system = create("cannot overwrite", "style.system");
    expect(await owner(root).commit(context(system, "system"), system)).toMatchObject({ status: "error", error: { code: "protected_resource" } });
    const foreign = create();
    if (foreign.primary?.kind !== "content") throw new Error("fixture requires content");
    foreign.primary.content.metadata.ref.scope = { kind: "project", project_id: `project_${"b".repeat(26)}` };
    foreign.primary.content.metadata.ref.digest = resourceContentDigest(foreign.primary.content);
    expect(await owner(root).commit(context(foreign, "foreign"), foreign)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
    const spoof = create();
    if (spoof.primary?.kind !== "content") throw new Error("fixture requires content");
    spoof.primary.content.metadata.origin = "system"; spoof.primary.content.metadata.ref.digest = resourceContentDigest(spoof.primary.content);
    expect(await owner(root).commit(context(spoof, "origin"), spoof)).toMatchObject({ status: "error", error: { code: "protected_resource" } });
    const wrongDigest = create();
    if (wrongDigest.primary?.kind !== "content") throw new Error("fixture requires content");
    wrongDigest.primary.content.body.text = "unhashed change";
    expect(await owner(root).commit(context(wrongDigest, "digest"), wrongDigest)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  });

  it("keeps corrupted committed bytes distinct from missing after restart", async () => {
    const root = await newRoot(); const command = create(); const admission = context(command, "corrupt");
    expect((await owner(root).commit(admission, command)).status).toBe("ok");
    const directory = join(root, "resource-style-revisions-v1"); const files = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const path = join(directory, files[0]!); const stored = JSON.parse(await readFile(path, "utf8")); stored.body.text = "corrupt";
    await writeFile(path, JSON.stringify(stored));
    for (let attempt = 0; attempt < 2; attempt++) expect(await owner(root).get(admission, identity)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  });

  it("rejects uncommitted and inaccessible dependency references before publishing", async () => {
    const root = await newRoot(); const source = create("source", "style.source");
    const dependent = create("dependent", "style.dependent");
    if (dependent.primary?.kind !== "content") throw new Error("fixture requires content");
    dependent.primary.content.metadata.dependencies = [source.primary!.state.ref]; rehash(dependent);
    expect(await owner(root).commit(context(dependent, "missing_dependency"), dependent)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
    expect((await owner(root).commit(context(source, "source"), source)).status).toBe("ok");
    expect((await owner(root).commit(context(dependent, "dependent"), dependent)).status).toBe("ok");
    const foreign = create("foreign", "style.foreign");
    if (foreign.primary?.kind !== "content") throw new Error("fixture requires content");
    foreign.primary.content.metadata.dependencies = [{ ...source.primary!.state.ref, scope: { kind: "project", project_id: `project_${"b".repeat(26)}` } }]; rehash(foreign);
    expect(await owner(root).commit(context(foreign, "foreign_dependency"), foreign)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
    const trash = trashCommand(source);
    expect(await owner(root).commit(context(trash, "referenced_source"), trash)).toMatchObject({ status: "error", error: { code: "dependency_conflict", conflicts: [{ id: "style.dependent" }] } });
  });

  it("requires a committed exact clone source and preserves its provenance", async () => {
    const root = await newRoot(); const source = create("source", "style.source");
    const clone = { ...create("clone", "style.clone"), action: "clone" as const };
    expect(await owner(root).commit(context(clone, "no_source"), clone)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
    if (clone.primary?.kind !== "content") throw new Error("fixture requires content");
    clone.primary.content.metadata.derived_from = source.primary!.state.ref; rehash(clone);
    expect(await owner(root).commit(context(clone, "uncommitted_source"), clone)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
    expect((await owner(root).commit(context(source, "source"), source)).status).toBe("ok");
    expect((await owner(root).commit(context(clone, "clone"), clone)).status).toBe("ok");
    expect(await owner(root).get(context(clone, "read"), { ...identity, id: "style.clone" })).toMatchObject({ status: "ok", value: { content: { metadata: { derived_from: source.primary!.state.ref } } } });
  });

  it("keeps global change notifications visible when a project default is cleared atomically", async () => {
    const root = await newRoot(); const initial = create();
    const project = { kind: "project", project_id: `project_${"b".repeat(26)}` } as const;
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const slot = { scope: project, kind: "style" as const, purpose: "narration" };
    const binding: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot, expected_revision: null, target: initial.primary!.state.ref }] };
    expect((await owner(root).commit(context(binding, "project_default", project), binding)).status).toBe("ok");
    const trash = { ...trashCommand(initial), default_changes: [{ slot, expected_revision: 0, target: null }] };
    expect((await owner(root).commit(context(trash, "trash", project), trash)).status).toBe("ok");
    expect(await catalog(root).changes(context(initial, "global_observer"), { scope: global, after_revision: 1, limit: 64 })).toMatchObject({ status: "ok", value: { through_revision: 3, items: [{ action: "trash", resource_ref: initial.primary!.state.ref, default_bindings: [] }] } });
    const projectChanges = await catalog(root).changes(context(initial, "project_observer", project), { scope: project, after_revision: 1, limit: 64 });
    expect(projectChanges).toMatchObject({ status: "ok", value: { items: [{ action: "set_default" }, { action: "trash", default_bindings: [{ revision: 1, target: null }] }] } });
  });

  it("rejects unrelated default mutations bundled with a primary resource change", async () => {
    const root = await newRoot(); const first = create("first", "style.first"); const second = create("second", "style.second");
    for (const [index, command] of [first, second].entries()) expect((await owner(root).commit(context(command, `create_${index}`), command)).status).toBe("ok");
    const slot = { scope: global, kind: "style" as const, purpose: "narration" };
    const setDefault: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot, expected_revision: null, target: second.primary!.state.ref }] };
    expect((await owner(root).commit(context(setDefault, "default"), setDefault)).status).toBe("ok");
    const unrelated = { ...trashCommand(first), default_changes: [{ slot, expected_revision: 0, target: null }] };
    expect(await owner(root).commit(context(unrelated, "unrelated"), unrelated)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
    expect(await catalog(root).getDefault(context(first, "read"), slot)).toMatchObject({ status: "ok", value: { revision: 0, target: second.primary!.state.ref } });
  });

  it("allows a failed new candidate to keep the older effective version eligible as a default", async () => {
    const root = await newRoot(); const initial = create();
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const update = create("failed candidate");
    if (update.primary?.kind !== "content") throw new Error("fixture requires content");
    update.primary.content.metadata.ref.revision = 1; rehash(update);
    const next: ResourceOwnerCommit<Body> = { ...update, action: "update", primary: { ...update.primary, expected_revision: 0, expected_state_revision: 0, state: { ...update.primary.state, state_revision: 1, status: { ...update.primary.state.status, effective_ref: initial.primary!.state.ref, projection: { state: "failed", ref: update.primary.state.ref, issues: ["index unavailable"] } } } } };
    expect(await owner(root).commit(context(next, "update"), next)).toMatchObject({ status: "ok", value: { result: { saved: true, live: true, projection: "failed", enabled: true } } });
    const setDefault: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot: { scope: global, kind: "style", purpose: "narration" }, expected_revision: null, target: initial.primary!.state.ref }] };
    expect(await owner(root).commit(context(setDefault, "default"), setDefault)).toMatchObject({ status: "ok", value: { default_bindings: [{ target: initial.primary!.state.ref }] } });
  });

  it("rejects a builtin default whose owner returns state for another identity", async () => {
    const root = await newRoot(); const system = create("system", "style.system");
    if (system.primary?.kind !== "content") throw new Error("fixture requires content");
    system.primary.content.metadata.origin = "system"; rehash(system);
    const content = system.primary.content; const state = system.primary.state;
    const repository = new FileResourceOwnerRepository({ root, kind: "style", body, isSystemId: (_kind, id) => id === "style.system", readSystem: async () => ({ content, state: { ...state, ref: { ...state.ref, id: "style.unrelated" } } }) });
    const command: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot: { scope: global, kind: "style", purpose: "narration" }, expected_revision: null, target: state.ref }] };
    expect(await repository.commit(context(command, "bad_system_state"), command)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  });

  it("bounds default purposes per resource and scope without truncating the catalog", async () => {
    const root = await newRoot(); const initial = create();
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const defaults: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: Array.from({ length: 32 }, (_, index) => ({ slot: { scope: global, kind: "style", purpose: `purpose.${index}` }, expected_revision: null, target: initial.primary!.state.ref })) };
    expect((await owner(root).commit(context(defaults, "defaults"), defaults)).status).toBe("ok");
    const extra: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot: { scope: global, kind: "style", purpose: "extra" }, expected_revision: null, target: initial.primary!.state.ref }] };
    expect(await owner(root).commit(context(extra, "extra"), extra)).toMatchObject({ status: "error", error: { code: "unsupported_capability" } });
    const page = await catalog(root).list(context(initial, "read"), { scope: global, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 64 });
    expect(page.status).toBe("ok");
    if (page.status !== "ok") throw new Error("catalog failed");
    expect(page.value.items[0]?.default_bindings).toHaveLength(32);
    expect(page.value.total_count).toBe(1);
  });

  it("retains exact history across content update, trash, restore and stale state writes", async () => {
    const root = await newRoot(); const initial = create("version zero");
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const changed = create("version one");
    if (changed.primary?.kind !== "content") throw new Error("fixture requires content");
    changed.primary.content.metadata.ref.revision = 1; rehash(changed);
    const update: ResourceOwnerCommit<Body> = { ...changed, action: "update", primary: { ...changed.primary, expected_revision: 0, expected_state_revision: 0, state: { ...changed.primary.state, state_revision: 1 } } };
    expect((await owner(root).commit(context(update, "update"), update)).status).toBe("ok");
    const trash = trashCommand(update); expect((await owner(root).commit(context(trash, "trash"), trash)).status).toBe("ok");
    expect(await owner(root).commit(context(trashCommand(initial), "stale"), trashCommand(initial))).toMatchObject({ status: "error", error: { code: "revision_conflict" } });
    const restore: ResourceOwnerCommit<Body> = { schema_version: 1, action: "restore", primary: { kind: "state", expected_revision: 1, expected_state_revision: 2, state: { ...update.primary!.state, state_revision: 3 } }, default_changes: [] };
    expect((await owner(root).commit(context(restore, "restore"), restore)).status).toBe("ok");
    const first = await owner(root).history(context(initial, "read"), identity, { limit: 1 });
    expect(first).toMatchObject({ status: "ok", value: { offset: 0, total_count: 2, items: [initial.primary!.state.ref] } });
    if (first.status !== "ok" || !first.value.next_cursor) throw new Error("history must continue");
    expect(await owner(root).history(context(initial, "read"), identity, { limit: 1, cursor: first.value.next_cursor })).toMatchObject({ status: "ok", value: { offset: 1, items: [update.primary!.state.ref] } });
    expect(await owner(root).readRevision(context(initial, "read"), initial.primary!.state.ref)).toMatchObject({ status: "ok", value: { body: { text: "version zero" } } });
    expect(await owner(root).get(context(initial, "read"), identity)).toMatchObject({ status: "ok", value: { content: { body: { text: "version one" } }, state: { state_revision: 3, status: { lifecycle: "live" } } } });
  });

  it("pages resources whose combined bodies exceed one record and rejects stale cursors", async () => {
    const root = await newRoot(); const access = context(create(), "read");
    for (let index = 0; index < 7; index++) {
      const command = create(`${index}${"x".repeat(180_000)}`, `style.item${index}`);
      expect((await owner(root).commit(context(command, `create_${index}`), command)).status).toBe("ok");
    }
    const query = { scope: global, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 3 } as const;
    const first = await catalog(root).list(access, { ...query, kinds: [] });
    expect(first).toMatchObject({ status: "ok", value: { offset: 0, total_count: 7 } });
    if (first.status !== "ok" || !first.value.next_cursor) throw new Error("catalog must continue");
    expect(first.value.items.map((item) => item.ref.id)).toEqual(["style.item0", "style.item1", "style.item2"]);
    const next = await catalog(root).list(access, { ...query, kinds: [], cursor: first.value.next_cursor });
    expect(next).toMatchObject({ status: "ok", value: { offset: 3, total_count: 7 } });
    if (next.status !== "ok" || !next.value.next_cursor) throw new Error("catalog must continue");
    expect(next.value.items.map((item) => item.ref.id)).toEqual(["style.item3", "style.item4", "style.item5"]);
    const last = await catalog(root).list(access, { ...query, kinds: [], cursor: next.value.next_cursor });
    expect(last.status).toBe("ok");
    if (last.status !== "ok") throw new Error("catalog failed");
    expect(last.value.items.map((item) => item.ref.id)).toEqual(["style.item6"]);
    expect(last.value.next_cursor).toBeUndefined();
    expect(await catalog(root).list(access, { ...query, kinds: [], query: "different", cursor: first.value.next_cursor })).toMatchObject({ status: "error", error: { code: "cursor_invalid" } });
    const additional = create("new", "style.new"); expect((await owner(root).commit(context(additional, "additional"), additional)).status).toBe("ok");
    expect(await catalog(root).list(access, { ...query, kinds: [], cursor: first.value.next_cursor })).toMatchObject({ status: "error", error: { code: "cursor_invalid" } });
    const directory = join(root, "resource-style-revisions-v1");
    const sizes = await Promise.all((await readdir(directory)).filter((name) => name.endsWith(".json")).map(async (name) => (await readFile(join(directory, name))).length));
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeGreaterThan(1_048_576);
    expect(sizes.every((size) => size < 1_048_576)).toBe(true);
  });

  it("filters origin and update time before counting and slicing catalog pages", async () => {
    const root=await newRoot(),access=context(create(),"filter_read");
    for(const [index,origin,date] of [[0,"user","2026-09-01T00:00:00Z"],[1,"agent",timestamp],[2,"user",timestamp],[3,"user",timestamp]] as const){
      const command=create("Source",`style.filtered${index}`);
      if(command.primary?.kind!=="content")throw Error("content required");
      Object.assign(command.primary.content.metadata,{origin,created_at:date,updated_at:date});rehash(command);
      expect((await owner(root).commit(context(command,`filter_${index}`),command)).status).toBe("ok");
    }
    const query={scope:global,kinds:[],query:"",lifecycle:"all",defaults_only:false,limit:1,origin:"user",updated_after:"2026-09-06T00:00:00Z"} as const;
    const first=await catalog(root).list(access,{...query,kinds:[]});
    expect(first).toMatchObject({status:"ok",value:{total_count:2,items:[{ref:{id:"style.filtered2"}}]}});
    if(first.status!=="ok"||!first.value.next_cursor)throw Error("filtered continuation required");
    const last=await catalog(root).list(access,{...query,kinds:[],cursor:first.value.next_cursor});
    expect(last).toMatchObject({status:"ok",value:{total_count:2,items:[{ref:{id:"style.filtered3"}}]}});
    if(last.status!=="ok")throw Error("filtered page failed");expect(last.value.next_cursor).toBeUndefined();
    for(const changed of [{origin:"agent" as const},{updated_after:"2026-09-05T00:00:00Z"}])expect(await catalog(root).list(access,{...query,...changed,kinds:[],cursor:first.value.next_cursor})).toMatchObject({status:"error",error:{code:"cursor_invalid"}});
  });

  it("enforces the same revision CAS between separate Node processes", async () => {
    const root = await newRoot(); const left = create("left process"); const right = create("right process");
    const paths = [join(root, "left-input.json"), join(root, "right-input.json")];
    await Promise.all([left, right].map((command, index) => writeFile(paths[index]!, JSON.stringify({ command, context: context(command, `process_${index}`) }))));
    const children = paths.map((path) => startWorker("owner", root, path));
    const outcomes = children.map((child) => workerMessage(child, hasResult));
    await Promise.all(children.map((child) => workerMessage(child, (message) => message === "ready")));
    for (const child of children) child.send("append");
    const results = await Promise.all(outcomes) as Array<{ result: { status: string; error?: { code: string } } }>;
    expect(results.map((result) => result.result.status).sort()).toEqual(["error", "ok"]);
    expect(results.find((result) => result.result.status === "error")?.result.error?.code).toBe("revision_conflict");
    expect(await owner(root).get(context(left, "read"), identity)).toMatchObject({ status: "ok", value: { content: { body: { text: results[0]?.result.status === "ok" ? "left process" : "right process" } } } });
  }, 25_000);

  it.each(["afterLinkBeforeSync", "afterLink"])("recovers the exact resource/default receipt after killing a writer at %s", async (boundary) => {
    const sourceRoot = await newRoot(); const targetRoot = await newRoot(); const initial = create();
    const slot = { scope: global, kind: "style" as const, purpose: "narration" };
    const command = { ...initial, default_changes: [{ slot, expected_revision: null, target: initial.primary!.state.ref }] };
    const admission = context(command, "crash_boundary");
    const original = await owner(sourceRoot).commit(admission, command); expect(original.status).toBe("ok");
    const record = (await new FileResourceCommitStore(sourceRoot).readSnapshot()).commits[0]!;
    await cp(join(sourceRoot, "resource-style-revisions-v1"), join(targetRoot, "resource-style-revisions-v1"), { recursive: true });
    const input = join(targetRoot, "commit-input.json"); await writeFile(input, JSON.stringify(record));
    const worker = startWorker(boundary, targetRoot, input);
    await workerMessage(worker, (message) => message === "linked"); await stopWorker(worker);
    expect(await owner(targetRoot).commit(admission, command)).toEqual(original);
    expect(await catalog(targetRoot).getDefault(admission, slot)).toMatchObject({ status: "ok", value: { revision: 0, target: initial.primary!.state.ref } });
    expect(await owner(targetRoot).get(admission, identity)).toMatchObject({ status: "ok", value: { content: { body: { text: "short sentences" } } } });
    expect((await readdir(join(targetRoot, "resource-commits-v1"))).some((name) => name.endsWith(".tmp"))).toBe(false);
  }, 25_000);

  it("fences corrupted catalog evidence and refuses a symlink namespace", async () => {
    const root = await newRoot(); const command = create(); const access = context(command, "initial");
    expect((await owner(root).commit(access, command)).status).toBe("ok");
    const directory = join(root, "resource-commits-v1"); const name = (await readdir(directory)).find((entry) => entry.endsWith(".json"))!;
    await writeFile(join(directory, name), "{broken");
    for (let attempt = 0; attempt < 2; attempt++) expect(await owner(root).recover(access)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
    const guardedRoot = await newRoot(); const outside = await newRoot(); await symlink(outside, join(guardedRoot, "resource-commits-v1"));
    expect(await owner(guardedRoot).commit(access, command)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
    expect(await readdir(outside)).toEqual([]);
  });

  it("limits catalog default visibility to the requested scope even for a broader caller", async () => {
    const root = await newRoot(); const initial = create();
    const project = { kind: "project", project_id: `project_${"b".repeat(26)}` } as const;
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const binding: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot: { scope: project, kind: "style", purpose: "narration" }, expected_revision: null, target: initial.primary!.state.ref }] };
    expect((await owner(root).commit(context(binding, "project_default", project), binding)).status).toBe("ok");
    const query = { scope: global, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 64 } as const;
    const broad = context(initial, "read", project);
    expect(await catalog(root).list(broad, { ...query, kinds: [] })).toMatchObject({ status: "ok", value: { items: [{ default_bindings: [] }] } });
    expect(await catalog(root).list(broad, { ...query, kinds: [], defaults_only: true })).toMatchObject({ status: "ok", value: { total_count: 0, items: [] } });
    expect(await catalog(root).list(broad, { ...query, kinds: [], scope: project, defaults_only: true })).toMatchObject({ status: "ok", value: { total_count: 1, items: [{ default_bindings: [{ scope: project }] }] } });
  });

  it("does not let a new effective revision borrow readiness from an older version", async () => {
    const root = await newRoot(); const initial = create();
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const next = revised(initial, "never validated");
    next.primary!.state.status.validation.ref = initial.primary!.state.ref;
    next.primary!.state.status.projection.ref = initial.primary!.state.ref;
    expect(await owner(root).commit(context(next, "borrowed_readiness"), next)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
    expect(await owner(root).get(context(initial, "read"), identity)).toMatchObject({ status: "ok", value: { content: { body: { text: "short sentences" } } } });
  });

  it("protects a source still used by an effective historical dependent", async () => {
    const root = await newRoot(); const source = create("source", "style.source"); const dependent = create("uses source", "style.dependent");
    if (dependent.primary?.kind !== "content") throw new Error("fixture requires content");
    dependent.primary.content.metadata.dependencies = [source.primary!.state.ref]; rehash(dependent);
    for (const [index, command] of [source, dependent].entries()) expect((await owner(root).commit(context(command, `create_${index}`), command)).status).toBe("ok");
    const candidate = revised(dependent, "failed candidate has no dependency");
    if (candidate.primary?.kind !== "content") throw new Error("fixture requires content");
    candidate.primary.content.metadata.dependencies = []; rehash(candidate);
    candidate.primary.state.status.effective_ref = dependent.primary.state.ref;
    candidate.primary.state.status.projection = { state: "failed", ref: candidate.primary.state.ref, issues: ["index failed"] };
    expect((await owner(root).commit(context(candidate, "candidate"), candidate)).status).toBe("ok");
    const trash = trashCommand(source);
    expect(await owner(root).commit(context(trash, "trash_source"), trash)).toMatchObject({ status: "error", error: { code: "dependency_conflict", conflicts: [{ id: "style.dependent" }] } });
  });

  it.each(["metadata", "state", "defaults", "mutating_input"])("rejects uncommitted %s supplied by a catalog descriptor callback", async (mode) => {
    const root = await newRoot(); const initial = create();
    expect((await owner(root).commit(context(initial, "initial"), initial)).status).toBe("ok");
    const invalidCatalog = new FileResourceCatalog({ root, describe: (value) => {
      if (mode === "mutating_input") value.metadata.summary = "uncommitted change";
      const result = { ...value.metadata, state_revision: value.state.state_revision, status: value.state.status, default_bindings: [...value.defaults], system_protected: false, allowed_operations: [...resourceOperationSchema.options], restrictions: [] };
      if (mode === "metadata") result.summary = "uncommitted change";
      if (mode === "state") result.state_revision = 99;
      if (mode === "defaults") result.default_bindings = [{ schema_version: 1, scope: global, kind: "style", purpose: "invented", revision: 0, target: initial.primary!.state.ref, updated_at: timestamp }];
      return result;
    } });
    expect(await invalidCatalog.list(context(initial, "read"), { scope: global, kinds: [], query: "", lifecycle: "all", defaults_only: false, limit: 64 })).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  });

  it("rejects stale default CAS and scopes catalog and change continuation", async () => {
    const root = await newRoot(); const initial = create(); const second = create("second", "style.second");
    for (const [index, command] of [initial, second].entries()) expect((await owner(root).commit(context(command, `create_${index}`), command)).status).toBe("ok");
    const slot = { scope: global, kind: "style" as const, purpose: "narration" };
    const setDefault: ResourceOwnerCommit<Body> = { schema_version: 1, action: "set_default", default_changes: [{ slot, expected_revision: null, target: initial.primary!.state.ref }] };
    expect((await owner(root).commit(context(setDefault, "default"), setDefault)).status).toBe("ok");
    const stale = { ...setDefault, default_changes: [{ slot, expected_revision: null, target: second.primary!.state.ref }] };
    expect(await owner(root).commit(context(stale, "stale_default"), stale)).toMatchObject({ status: "error", error: { code: "revision_conflict", default_conflicts: [slot] } });
    expect(await catalog(root).getDefault(context(initial, "read"), slot)).toMatchObject({ status: "ok", value: { revision: 0, target: initial.primary!.state.ref } });
    const access = context(initial, "read"); const project = { kind: "project", project_id: `project_${"b".repeat(26)}` } as const;
    const broad = context(initial, "broad", project);
    const query = { scope: global, kinds: [], query: "", lifecycle: "all" as const, defaults_only: false, limit: 1 };
    const page = await catalog(root).list(access, query);
    if (page.status !== "ok" || !page.value.next_cursor) throw new Error("expected catalog continuation");
    expect(await catalog(root).list(broad, { ...query, scope: project, cursor: page.value.next_cursor })).toMatchObject({ status: "error", error: { code: "cursor_invalid" } });
    const changes = await catalog(root).changes(access, { scope: global, after_revision: 0, limit: 1 });
    expect(changes).toMatchObject({ status: "ok", value: { through_revision: 1, catalog_revision: 3, items: [{ action: "create" }] } });
    if (changes.status !== "ok" || !changes.value.next_cursor) throw new Error("expected change continuation");
    const cursor = changes.value.next_cursor;
    expect(await catalog(root).changes(broad, { scope: project, after_revision: cursor.after_revision, limit: 1, cursor })).toMatchObject({ status: "error", error: { code: "cursor_invalid" } });
    const next = await catalog(root).changes(access, { scope: global, after_revision: cursor.after_revision, limit: 1, cursor });
    expect(next).toMatchObject({ status: "ok", value: { through_revision: 2, items: [{ resource_ref: second.primary!.state.ref }] } });
    if (next.status !== "ok" || !next.value.next_cursor) throw new Error("expected last change page");
    const last = await catalog(root).changes(access, { scope: global, after_revision: next.value.next_cursor.after_revision, limit: 1, cursor: next.value.next_cursor });
    expect(last).toMatchObject({ status: "ok", value: { through_revision: 3, items: [{ action: "set_default" }] } });
    expect(last.status === "ok" && last.value.next_cursor).toBeUndefined();
  });

  it.each(["resource-commits-v1", "resource-style-revisions-v1"])("retains explicit quarantine evidence in %s across restart", async (namespace) => {
    const root = await newRoot(); const command = create(); const access = context(command, "initial");
    expect((await owner(root).commit(access, command)).status).toBe("ok");
    const directory = join(root, namespace); const name = (await readdir(directory)).find((entry) => entry.endsWith(".json"))!;
    await rename(join(directory, name), join(directory, `${name}.test.bad`));
    for (let attempt = 0; attempt < 2; attempt++) expect(await owner(root).get(access, identity)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
    expect(await readdir(directory)).toContain(`${name}.test.bad`);
  });

  it("snapshots trusted operation identity and scope before asynchronous publication", async () => {
    const root = await newRoot(); const command = create(); const project = { kind: "project", project_id: `project_${"b".repeat(26)}` } as const;
    const rawContext = { ...context(command, "original_context", project) }; const original = structuredClone(rawContext);
    let announce!: () => void; let resume!: () => void;
    const paused = new Promise<void>((resolve) => { announce = resolve; }); const gate = new Promise<void>((resolve) => { resume = resolve; });
    const repository = new FileResourceOwnerRepository({ root, kind: "style", body, isSystemId: () => false, hooks: { afterBody: async () => { announce(); await gate; } } });
    const pending = repository.commit(rawContext, command); await paused;
    rawContext.actor = "system"; rawContext.task_scope = global; rawContext.allow_global = false; rawContext.operation_id = "resource_operation_changed"; resume();
    expect(await pending).toMatchObject({ status: "ok", value: { operation_id: "resource_operation_original_context" } });
    expect(await owner(root).lookupOperation(original, original.operation_id, original.command_digest)).toMatchObject({ status: "committed" });
  });

  it("binds receipt lookup to the same trusted actor and task scope as replay", async () => {
    const root = await newRoot(); const command = create(); const access = context(command, "initial");
    expect((await owner(root).commit(access, command)).status).toBe("ok");
    expect(await owner(root).lookupOperation({ ...access, actor: "user" }, access.operation_id, access.command_digest)).toEqual({ status: "conflict" });
    expect(await owner(root).lookupOperation({ ...access, task_scope: { kind: "project", project_id: `project_${"b".repeat(26)}` } }, access.operation_id, access.command_digest)).toEqual({ status: "conflict" });
  });
});

it("validates current packaged lookup and its one-version history using the original body contract", async () => {
  const root = await newRoot(), command = create("packaged", "style.system");
  if (command.primary?.kind !== "content") throw new Error("fixture");
  const content = command.primary.content; content.metadata.origin = "system"; content.metadata.ref.digest = resourceContentDigest(content);
  const ref = content.metadata.ref, state = command.primary.state;
  const options = { root, kind: "style" as const, body, isSystemId: (_kind: string, id: string) => id === ref.id, getSystem: async () => ({ content, state }) };
  const reader = new FileResourceOwnerRepository(options), id = { id: ref.id, kind: ref.kind, scope: ref.scope }, access = context(command, "read_current_system");
  expect(await reader.get(access, id)).toEqual({ status: "ok", value: { content, state } });
  expect(await reader.history(access, id, { limit: 1 })).toMatchObject({ status: "ok", value: { items: [ref], total_count: 1 } });
  const wrong = new FileResourceOwnerRepository({ ...options, getSystem: async () => ({ content: { ...content, body: { text: "substituted" } }, state }) });
  expect(await wrong.get(access, id)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(await reader.get(access, { ...id, id: "style.other" })).toEqual({ status: "ok", value: undefined });
});

it("resolves cross-kind exact packaged dependencies and rejects altered original source evidence", async () => {
  const root = await newRoot(), system = create("packaged knowledge", "knowledge.system");
  if (system.primary?.kind !== "content") throw new Error("fixture");
  const content = system.primary.content;
  content.metadata.origin = "system"; content.metadata.ref.kind = "knowledge"; content.metadata.ref.digest = resourceContentDigest(content);
  const state = system.primary.state;
  const custom = create("depends on actual packaged knowledge");
  if (custom.primary?.kind !== "content") throw new Error("fixture");
  custom.primary.content.metadata.dependencies = [content.metadata.ref]; rehash(custom);
  const options = { root, kind: "style" as const, body, isSystemId: (kind: string, id: string) => kind === "knowledge" && id === "knowledge.system" };
  expect(await new FileResourceOwnerRepository(options).commit(context(custom, "without_system_port"), custom)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  const invalid = new FileResourceOwnerRepository({ ...options, readSystemDependency: async () => ({ content: { ...content, body: { text: "substituted" } }, state }) });
  expect(await invalid.commit(context(custom, "forged_system_body"), custom)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  const reader = new FileResourceOwnerRepository({ ...options, readSystemDependency: async () => ({ content, state }) });
  expect(await reader.commit(context(custom, "cross_kind_system"), custom)).toMatchObject({ status: "ok" });
  expect(await reader.get(context(custom, "read_dependency"), identity)).toMatchObject({ status: "ok", value: { content: { metadata: { dependencies: [content.metadata.ref] } } } });
});

 it("reads immutable validation diagnostics from an exact original completion receipt",async()=>{
  const root=await newRoot(),repository=owner(root),initial=create();
  initial.primary!.state.status.validation={ref:initial.primary!.state.ref,state:"failed",issues:["Original criterion failed"]};
  initial.primary!.state.status.effective_ref=null;
  const result=await repository.commit(context(initial,"original-failure"),initial);
  if(result.status!=="ok")throw Error("Original commit required");
  const receipt=result.value;
  const next=revised(initial,"Corrected current candidate");
  expect((await repository.commit(context(next,"later-pass"),next)).status).toBe("ok");
  expect(await repository.readValidationIssues({actor:"user",task_scope:global,allow_global:true},receipt)).toEqual(["Original criterion failed"]);
  await expect(repository.readValidationIssues({actor:"agent",task_scope:{kind:"project",project_id:`project_${"b".repeat(26)}`},allow_global:false},receipt)).rejects.toThrow();
  await expect(repository.readValidationIssues({actor:"user",task_scope:global,allow_global:true},{...receipt,command_digest:"f".repeat(64)})).rejects.toThrow("resource_validation_original_receipt_mismatch");
 });

it("[agent-perf] uses one fresh catalog snapshot for all discovery kinds and fallback terms", async () => {
  const root=await newRoot(), initial=create(), access=context(initial,"read");
  const service=catalog(root);
  const query={scope:global,kinds:[],query:"",lifecycle:"all" as const,defaults_only:false,limit:1};
  const groups=[[{...query,query:"unrelated"},query],[{...query,kinds:["knowledge" as const]}],[{...query,kinds:["skill" as const]}]];
  const read=vi.spyOn(FileResourceCommitStore.prototype,"readSnapshot");
  try {
    const first=await service.listFirstByGroup(access,groups);
    expect(first).toMatchObject({status:"ok",value:[{index:1,page:{items:[]}},{index:0,page:{items:[]}},{index:0,page:{items:[]}}]});
    expect(read).toHaveBeenCalledTimes(1);
    expect((await owner(root).commit(context(initial,"initial"),initial)).status).toBe("ok");
    read.mockClear();
    const second=await service.listFirstByGroup(access,groups);
    expect(second).toMatchObject({status:"ok",value:[{index:1,page:{total_count:1,catalog_revision:1}},{index:0,page:{items:[]}},{index:0,page:{items:[]}}]});
    expect(read).toHaveBeenCalledTimes(1);
    if(second.status==="ok") expect(await service.list(access,query)).toEqual({status:"ok",value:second.value[0]!.page});
    const foreign={kind:"project" as const,project_id:`project_${"x".repeat(26)}`};
    read.mockClear();
    expect(await service.listFirstByGroup(access,[[query,{...query,scope:foreign}]])).toMatchObject({status:"error",error:{code:"scope_denied"}});
    expect(read).not.toHaveBeenCalled();
  } finally {read.mockRestore();}
});
