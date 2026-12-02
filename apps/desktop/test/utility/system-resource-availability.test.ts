import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, rm, cp, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { unwrapResource } from "@onepix/application";
import { KnowledgeResourceOwner, knowledgeResourceBodySchema, describeResource, StyleResourceOwner } from "@onepix/library-management";
import { FileResourceCatalog, FileResourceIntentAdmissionStore, FileResourceOwnerRepository, FileKnowledgeProjectionStore, FileSystemResourceAvailabilityStore } from "@onepix/persistence";
import { styleSourceBodySchema, type ResourceRevisionRef, type ResourceState } from "@onepix/domain";
import { loadPackagedCreationResources } from "../../src/utility/resources/packaged-inventory.js";
import { DesktopSystemResourceAvailability } from "../../src/utility/resources/system-availability.js";
import { canonicalAgentJson, recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";

import { StyleFontLoader } from "../../../../packages/resources/src/node/style-font-loader.js";
import { StyleSourceValidator } from "../../../../packages/resources/src/node/style-source-validator.js";

// These tests reopen real package sources and verify durable native receipts.
vi.setConfig({ testTimeout: 60_000 });

const roots: string[] = [];
const packagedAttachments = "packaged-resource-cache-v1";
let packagedSeedRoot: string;

beforeAll(async () => {
  packagedSeedRoot = await mkdtemp(join(tmpdir(), "onepix-system-availability-seed-"));
  await loadPackagedCreationResources({ root: packagedSeedRoot, resourcesRoot: resolve("resources"), signal: AbortSignal.timeout(90_000) });
}, 120_000);
afterAll(async () => {
  try {
    if (packagedSeedRoot) await rm(packagedSeedRoot, { recursive: true, force: true });
  } finally {
    vi.resetConfig();
  }
});
afterEach(async ({task}) => {vi.restoreAllMocks();for(const root of roots.splice(0)){if(task.result?.state==="fail")await cp(root,join(freshOutputRoot("system-resource-availability-failed"),root.split("/").pop()!),{recursive:true});await rm(root,{recursive:true,force:true});}});

async function createResourceRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  // Only immutable attachments are shared. Each test owns its receipts, indexes and mutations.
  await cp(join(packagedSeedRoot, packagedAttachments), join(root, packagedAttachments), {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  });
  return root;
}

const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true } as const;
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const policy = hash({ owner: "knowledge", parser: 1, indexer: 1 });
const query = { scope, kinds: [] as ("knowledge")[], query: "", lifecycle: "all", defaults_only: false, limit: 64 } as const;
async function setup(existingRoot?: string, options: { policyKey?: string; beforeManifest?: () => Promise<void> } = {}) {
  const selectedPolicy = options.policyKey ?? policy;
  const root = existingRoot ?? await createResourceRoot("onepix-system-availability-");
  let availability: DesktopSystemResourceAvailability | undefined;
  const storageFailures: unknown[] = [];
  const inventory = await loadPackagedCreationResources({ root, resourcesRoot: resolve("resources"), state: (ref: ResourceRevisionRef): Promise<ResourceState | undefined> => availability?.read(ref) ?? Promise.resolve(undefined),
    onAttachmentStorageFailure: error => { if (storageFailures.length < 2) storageFailures.push(error); },
  }).catch((error: unknown) => {
    if (storageFailures.length === 0) throw error;
    throw new AggregateError([error, ...storageFailures], "Original packaged attachment initialization failed");
  });
  const repository = new FileResourceOwnerRepository({ root, kind: "knowledge", body: knowledgeResourceBodySchema, ...inventory.repositoryOptions("knowledge", knowledgeResourceBodySchema) });
  const projections = new FileKnowledgeProjectionStore({ root: join(root, `knowledge-index-${selectedPolicy}`), files: inventory.files, ...(options.beforeManifest ? { hooks: { beforeManifest: options.beforeManifest } } : {}) });
  const knowledge = new KnowledgeResourceOwner({ repository, admissions: new FileResourceIntentAdmissionStore({ root, kind: "knowledge", body: knowledgeResourceBodySchema, isSystemId: inventory.isSystemId }), isSystemId: inventory.isSystemId, digests: { digest: async value => hash(value) }, files: inventory.files, projections });
  const store = new FileSystemResourceAvailabilityStore(root);
  availability = new DesktopSystemResourceAvailability({ store, source: inventory, owners: { knowledge }, policyKeys: { knowledge: selectedPolicy }, clock: () => "2026-09-08T01:00:00Z" });
  const catalog = new FileResourceCatalog({ root, system: () => inventory.headers(), describe: describeResource });
  const ref = (await inventory.headers()).find(value => value.metadata.ref.kind === "knowledge" && value.metadata.ref.id === "brief.outcome")!.metadata.ref;
  return { root, inventory, repository, projections, knowledge, store, availability, catalog, ref };
}

it("makes actual packaged knowledge usable through original validation, indexing, citation and default receipts", async () => {
  const f = await setup();
  const before = unwrapResource(await f.catalog.list(access, query));
  const original = await f.inventory.read(f.ref);
  const validate = vi.spyOn(f.knowledge, "validateVersion"), project = vi.spyOn(f.knowledge, "projectVersion");
  expect(await f.availability.read(f.ref)).toBeUndefined();
  expect((await f.inventory.read(f.ref))!.state.status.effective_ref).toBeNull();
  expect(validate).not.toHaveBeenCalled(); expect(project).not.toHaveBeenCalled();
  const receipt = unwrapResource(await f.availability.ensure(access, f.ref));
  expect(receipt.validation).toEqual({ validation: { state: "passed", issues: [] }, projection_required: true });
  expect(receipt.projection).toMatchObject({ ref: f.ref, state: "ready", issues: [] });
  const owned = (await f.inventory.read(f.ref))!;
  expect(owned.content).toEqual(original!.content);
  expect(owned.state.status).toMatchObject({ requested_enabled: true, effective_ref: f.ref, validation: { ref: f.ref, state: "passed" }, projection: { ref: f.ref, state: "ready" } });
  expect(unwrapResource(await f.repository.get(access, { id: f.ref.id, kind: "knowledge", scope }))!.state).toEqual(owned.state);
  expect(unwrapResource(await f.repository.readVersion(access, f.ref))!.recorded_state).toEqual(owned.state);
  const after = unwrapResource(await f.catalog.list(access, query));
  expect(after.catalog_revision).toBe(before.catalog_revision);
  expect(after.system_inventory_digest).not.toBe(before.system_inventory_digest);
  expect(after.items.find(value => value.ref.id === f.ref.id)!.status).toEqual(owned.state.status);
  const searchInput = { query: "第一次手冲咖啡", limit: 8 };
  const search = unwrapResource(await f.knowledge.search(access, f.ref, searchInput));
  expect(search.indexed).toBe(true); expect(search.items).toHaveLength(1);
  expect(search.items[0]!.citation).toMatchObject({ resource_ref: f.ref, section_id: "content", interpretation: "source_material", usage: { state: "unknown" } });
  const slot = { scope, kind: "knowledge", purpose: "research" } as const;
  unwrapResource(await f.knowledge.mutate({ ...access, allow_global_write: true, operation_id: "resource_operation_builtin_default", timestamp: "2026-09-08T01:01:00Z" }, { schema_version: 1, action: "set_default", change: { slot, expected_revision: null, target: f.ref }, reason: "Use the validated packaged research source" }));
  expect(unwrapResource(await f.catalog.getDefault(access, slot))!.target).toEqual(f.ref);
  expect(unwrapResource(await f.catalog.list(access, query)).catalog_revision).toBe(before.catalog_revision + 1);
  const restart = await setup(f.root);
  const rebuild = vi.spyOn(restart.projections, "rebuild");
  expect(unwrapResource(await restart.availability.ensure(access, f.ref))).toEqual(receipt);
  expect(rebuild).not.toHaveBeenCalled();
  expect((await restart.inventory.read(f.ref))!.state).toEqual(owned.state);
  expect(unwrapResource(await restart.knowledge.search(access, f.ref, searchInput))).toEqual(search);
});

it("keeps concurrent requests on one original admission and exposes pending progress without read-triggered effects", async () => {
  const f = await setup();
  const arrived = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const actual = f.projections.rebuild.bind(f.projections);
  const contexts: unknown[] = [];
  const rebuild = vi.spyOn(f.projections, "rebuild").mockImplementation(async (...args) => {
    contexts.push(args[0]);
    const original = unwrapResource(await f.store.get({ ref: f.ref, policy_key: policy }))!;
    expect(original.validation?.validation.state).toBe("passed");
    expect(args[0]).toEqual(original.context);
    arrived.resolve(); await release.promise;
    return actual(...args);
  });
  const first = f.availability.ensure(access, f.ref); await arrived.promise;
  const pending = (await f.inventory.read(f.ref))!.state;
  expect(pending.status).toMatchObject({ effective_ref: null, validation: { state: "passed" }, projection: { state: "pending" } });
  await f.catalog.list(access, query); await f.availability.read(f.ref);
  expect(rebuild).toHaveBeenCalledTimes(1);
  const second = f.availability.ensure(access, f.ref);
  release.resolve();
  const [a, b] = (await Promise.all([first, second])).map(unwrapResource);
  expect(a).toEqual(b); expect(a!.projection?.state).toBe("ready");
  expect(contexts.every(context => canonicalAgentJson(context) === canonicalAgentJson(a!.context))).toBe(true);
  expect(await f.store.validation(a!.binding, a!.revision, { validation: { state: "failed", issues: ["Replace an original terminal"] }, projection_required: true })).toMatchObject({ status: "error", error: { code: "operation_conflict" } });
});

it("publishes a protected Skill only with an exact immutable creator trial proof", async () => {
  const f=await setup();
  const ref=(await f.inventory.headers()).find(item=>item.metadata.ref.kind==="skill"&&item.metadata.ref.id==="web-research")!.metadata.ref;
  const candidate=await f.inventory.read(ref);
  expect((candidate?.content.body as {manifest?:{effect_requirements?:unknown}})?.manifest?.effect_requirements).toMatchObject({schema_version:1,research:{network:{kind:"public_only"},actions:["web.search"]}});
  const binding={ref,policy_key:hash({kind:"skill",evaluation:1})};
  const before=await f.inventory.read(ref);
  const receipt=unwrapResource(await f.store.admit(binding,{actor:"system",task_scope:scope,allow_global:true,operation_id:"resource_operation_skill_proof_test",timestamp:"2026-09-08T01:00:00Z"}));
  const proof={schema_version:1 as const,trial_id:`trial_${"a".repeat(32)}`,task_session_id:`task_session_${"b".repeat(26)}`,creator_operation_id:"resource_operation_original_skill_proof",candidate_ref:ref,bundle_digest:"c".repeat(64),examples_digest:"d".repeat(64),dependency_digest:"e".repeat(64),requirements_digest:"f".repeat(64),trial_evidence_digest:"1".repeat(64)};
  const published=unwrapResource(await f.store.skillProof(binding,receipt.revision,proof));
  expect(published.skill_proof).toEqual(proof);
  expect(published.validation).toEqual({validation:{state:"passed",issues:[]},projection_required:false});
  expect(await f.store.skillProof(binding,published.revision,{...proof,trial_evidence_digest:"2".repeat(64)})).toMatchObject({status:"error",error:{code:"operation_conflict"}});
  expect((await f.inventory.read(ref))?.content).toEqual(before?.content);
});

it("never borrows system context to evaluate a protected method",async()=>{
 const f=await setup(),ref=(await f.inventory.headers()).find(item=>item.metadata.ref.kind==="skill"&&item.metadata.ref.id==="web-research")!.metadata.ref;
 const validateVersion=vi.fn(async()=>{throw Error("System context must not call a model or creator evaluator");});
 const availability=new DesktopSystemResourceAvailability({store:f.store,source:f.inventory,owners:{skill:{validateVersion,projectVersion:vi.fn(async()=>{throw Error("Unexpected projection");})}},policyKeys:{skill:hash({kind:"skill",evaluation:1})},clock:()=>"2026-09-08T01:00:00Z"});
 expect(await availability.ensure(access,ref)).toMatchObject({status:"error",error:{code:"unsupported_capability"}});
 expect(validateVersion).not.toHaveBeenCalled();
 expect(await f.store.get({ref,policy_key:hash({kind:"skill",evaluation:1})})).toEqual({status:"ok",value:undefined});
});

it("rejects foreign callers, custom identities, changed source pins and projection without recorded validation", async () => {
  const f = await setup();
  const system = { actor: "system", task_scope: scope, allow_global: true, operation_id: "resource_operation_host_validation", timestamp: "2026-09-08T01:00:00Z" } as const;
  const foreign = { actor: "agent", task_scope: { kind: "project", project_id: `project_${"x".repeat(26)}` }, allow_global: false } as const;
  expect(await f.availability.ensure(foreign, f.ref)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await f.availability.ensure(access, { ...f.ref, id: "knowledge.custom" })).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  expect(await f.availability.ensure(access, { ...f.ref, digest: "f".repeat(64) })).toMatchObject({ status: "error", error: { code: "not_found" } });
  expect(await f.knowledge.projectVersion(system, f.ref)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect(await f.knowledge.validateVersion({ ...system, actor: "agent" }, f.ref)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await f.knowledge.validateVersion(system, { ...f.ref, id: "knowledge.custom" })).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  expect(await f.availability.read(f.ref)).toBeUndefined();
  const identity = { id: f.ref.id, kind: "knowledge", scope } as const;
  const mutation = { schema_version: 1, action: "set_enabled", identity, expected_revision: 0, expected_state_revision: 0, enabled: true, reason: "Cannot bypass protected availability" };
  expect(await f.knowledge.mutate({ ...system, actor: "agent" }, mutation)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await f.knowledge.mutate({ ...system, actor: "agent", allow_global_write: true }, mutation)).toMatchObject({ status: "error", error: { code: "protected_resource" } });
  const alteration = { media_type: "text/plain", bytes: new TextEncoder().encode("alter builtin") };
  expect(await f.inventory.files.put(access, identity, alteration)).toMatchObject({ status: "error", error: { code: "scope_denied" } });
  expect(await f.inventory.files.put({ ...access, allow_global_write: true }, identity, alteration)).toMatchObject({ status: "error", error: { code: "protected_resource" } });
});

it("recovers the original ready publication after lost acknowledgement without rerunning the index", async () => {
  const f = await setup(), publish = f.store.projection.bind(f.store);
  vi.spyOn(f.store, "projection").mockImplementationOnce(async (...args) => { unwrapResource(await publish(...args)); throw new Error("Publication committed but acknowledgement lost"); });
  expect(await f.availability.ensure(access, f.ref)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  const stored = unwrapResource(await f.store.get({ ref: f.ref, policy_key: policy }))!;
  expect(stored.projection?.state).toBe("ready");
  const restarted = await setup(f.root), rebuild = vi.spyOn(restarted.projections, "rebuild");
  expect(unwrapResource(await restarted.availability.ensure(access, f.ref))).toEqual(stored);
  expect(rebuild).not.toHaveBeenCalled();
});

it("reconciles the same indexed source and operation when receipt publication was interrupted", async () => {
  const f = await setup();
  vi.spyOn(f.store, "projection").mockImplementationOnce(async () => { throw new Error("Interrupted before publishing derived receipt"); });
  expect(await f.availability.ensure(access, f.ref)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  const original = unwrapResource(await f.store.get({ ref: f.ref, policy_key: policy }))!;
  expect(original.validation?.validation.state).toBe("passed"); expect(original.projection).toBeUndefined();
  expect((await f.inventory.read(f.ref))!.state.status.effective_ref).toBeNull();
  const indexRoot = join(f.root, `knowledge-index-${policy}`);
  const snapshot = async () => {
    const paths = await readdir(indexRoot, { recursive: true, withFileTypes: true });
    return Promise.all(paths.filter(value => value.isFile() && value.name.endsWith(".json")).map(async value => ({ path: join(value.parentPath, value.name), bytes: (await readFile(join(value.parentPath, value.name))).toString("base64") })));
  };
  const before = await snapshot(); expect(before.length).toBeGreaterThan(0);
  const restarted = await setup(f.root), rebuild = vi.spyOn(restarted.projections, "rebuild");
  const recovered = unwrapResource(await restarted.availability.ensure(access, f.ref));
  expect(recovered.context).toEqual(original.context); expect(recovered.projection?.state).toBe("ready");
  expect(rebuild).toHaveBeenCalledTimes(1); expect(rebuild.mock.calls[0]![0]).toEqual(original.context);
  expect(await snapshot()).toEqual(before);
});

it("keeps failed actual indexing unavailable and uses distinct derived evidence after a knowledge policy change", async () => {
  const f = await setup(undefined, { beforeManifest: async () => { throw new Error("Actual index manifest publication interrupted"); } });
  const failed = unwrapResource(await f.availability.ensure(access, f.ref));
  expect(failed.validation?.validation.state).toBe("passed"); expect(failed.projection?.state).toBe("failed");
  expect((await f.inventory.read(f.ref))!.state.status.effective_ref).toBeNull();
  expect(unwrapResource(await f.knowledge.search(access, f.ref, { query: "第一次手冲咖啡", limit: 8 })).indexed).toBe(false);
  const newPolicy = hash({ owner: "knowledge", parser: 1, indexer: 2 });
  const next = await setup(f.root, { policyKey: newPolicy });
  expect(await next.availability.read(f.ref)).toBeUndefined();
  const completed = unwrapResource(await next.availability.ensure(access, f.ref));
  expect(completed.context.operation_id).not.toBe(failed.context.operation_id);
  expect(completed.projection?.state).toBe("ready");
  expect(unwrapResource(await next.store.get(failed.binding))).toEqual(failed);
});

it("does not fabricate availability when original source bytes or a protected receipt are missing or corrupt", async () => {
  const f = await setup();
  const body = knowledgeResourceBodySchema.parse((await f.inventory.read(f.ref))!.content.body);
  if (body.subtype !== "document") throw new Error("Expected actual document");
  const manifest = join(f.root, packagedAttachments, "resource-knowledge-files-v1", recordFileName(body.sections[0]!.content.id));
  await rename(manifest, `${manifest}.unavailable`);
  expect(await f.availability.ensure(access, f.ref)).toMatchObject({ status: "error" });
  expect((await f.inventory.read(f.ref))!.state.status.effective_ref).toBeNull();
  const admission = unwrapResource(await f.store.get({ ref: f.ref, policy_key: policy }))!;
  expect(admission.validation).toBeUndefined();
  await rename(`${manifest}.unavailable`, manifest);
  const chunk = join(f.root, packagedAttachments, "resource-knowledge-files-v1", recordFileName(`${body.sections[0]!.content.id}:chunk:0`));
  const originalChunk = await readFile(chunk);
  const damaged = JSON.parse(originalChunk.toString("utf8")) as { data: string }; damaged.data = Buffer.from("corrupted source bytes").toString("base64");
  await writeFile(chunk, JSON.stringify(damaged));
  expect(await f.availability.ensure(access, f.ref)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  expect((await f.inventory.read(f.ref))!.state.status.effective_ref).toBeNull();
  await writeFile(chunk, originalChunk);
  const success = unwrapResource(await f.availability.ensure(access, f.ref));
  expect(success.context).toEqual(admission.context);
  const key = hash(success.binding), file = join(f.root, "system-resource-availability-v1", recordFileName(key));
  await writeFile(file, "{corrupt original receipt");
  expect(await f.store.get(success.binding)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  expect(await f.availability.ensure(access, f.ref)).toMatchObject({ status: "error", error: { code: "recovery_required" } });
  await expect(f.inventory.read(f.ref)).rejects.toThrow();
  expect((await readdir(join(f.root, "system-resource-availability-v1"))).some(name => name.endsWith(".bad"))).toBe(true);
});

it("uses the actual style source and font validator while an unavailable preview remains pending", async () => {
  const root = await createResourceRoot("onepix-system-style-");
  let availability: DesktopSystemResourceAvailability | undefined;
  const inventory = await loadPackagedCreationResources({ root, resourcesRoot: resolve("resources"), state: ref => availability?.read(ref) ?? Promise.resolve(undefined) });
  const fonts = new StyleFontLoader({ packagedRoot: resolve("resources"), files: inventory.files });
  const loadFont = vi.spyOn(fonts, "load");
  const styles = new StyleResourceOwner({ repository: new FileResourceOwnerRepository({ root, kind: "style", body: styleSourceBodySchema, ...inventory.repositoryOptions("style", styleSourceBodySchema) }), admissions: new FileResourceIntentAdmissionStore({ root, kind: "style", body: styleSourceBodySchema, isSystemId: inventory.isSystemId }), isSystemId: inventory.isSystemId, digests: { digest: async value => hash(value) }, files: inventory.files, bytesDigest: { digest: async bytes => createHash("sha256").update(bytes).digest("hex") }, validation: new StyleSourceValidator({ files: inventory.files, fonts }) });
  availability = new DesktopSystemResourceAvailability({ store: new FileSystemResourceAvailabilityStore(root), source: inventory, owners: { style: styles }, policyKeys: { style: hash({ source: 1, renderer: "unavailable" }) }, clock: () => "2026-09-08T01:00:00Z" });
  const ref = (await inventory.headers()).find(value => value.metadata.ref.kind === "style" && value.metadata.ref.id === "onepix-neutral.brand")!.metadata.ref;
  const receipt = unwrapResource(await availability.ensure(access, ref));
  expect(receipt.validation?.validation).toEqual({ state: "passed", issues: [] });
  expect(loadFont).toHaveBeenCalled();
  expect(receipt.projection).toMatchObject({ ref, state: "pending" });
  expect((await inventory.read(ref))!.state.status.effective_ref).toBeNull();
  expect(unwrapResource(await availability.ensure(access, ref))).toEqual(receipt);
});

it("uses the actual collection policy without inventing an index or source revision", async () => {
  const f = await setup();
  const ref = (await f.inventory.headers()).find(value => value.metadata.ref.id === "creative-briefing")!.metadata.ref;
  const rebuild = vi.spyOn(f.projections, "rebuild");
  const receipt = unwrapResource(await f.availability.ensure(access, ref));
  expect(receipt.validation).toEqual({ validation: { state: "passed", issues: [] }, projection_required: false });
  expect(receipt.projection).toBeUndefined(); expect(rebuild).not.toHaveBeenCalled();
  expect((await f.inventory.read(ref))!.state.status).toMatchObject({ effective_ref: ref, projection: { state: "not_required", ref } });
});

it("rejects an actual projection result relabeled as another exact source", async () => {
  const f = await setup(), original = f.projections.rebuild.bind(f.projections);
  vi.spyOn(f.projections, "rebuild").mockImplementationOnce(async (...args) => {
    const actual = unwrapResource(await original(...args));
    return { status: "ok", value: { ...actual, ref: { ...actual.ref, digest: "f".repeat(64) } } };
  });
  expect(await f.availability.ensure(access, f.ref)).toMatchObject({ status: "error", error: { code: "validation_failed" } });
  expect((await f.inventory.read(f.ref))!.state.status.effective_ref).toBeNull();
  expect(unwrapResource(await f.store.get({ ref: f.ref, policy_key: policy }))!.projection).toBeUndefined();
});

it("persists the original admission before its preparation hook and starts no effects when that hook fails", async () => {
  const f = await setup(), validate = vi.spyOn(f.knowledge, "validateVersion");
  let original: unknown;
  const result = await f.availability.ensure(access, f.ref, { beforeEffects: async receipt => {
    original = unwrapResource(await f.store.get(receipt.binding));
    expect(original).toEqual(receipt); expect(receipt.revision).toBe(0);
    throw Error("preparation_control_not_durable");
  } });
  expect(original).toBeDefined(); expect(result.status).toBe("error"); expect(validate).not.toHaveBeenCalled();
});
