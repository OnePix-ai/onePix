import { constants } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { unwrapResource } from "@onepix/application";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
import * as discovery from "../../../../packages/node-engine/src/internal/utility/resources/creation-resource-discovery.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); }, 30_000);
const scope = { kind: "global" } as const;
const access = { actor: "agent", task_scope: scope, allow_global: true } as const;
const signal = () => new AbortController().signal;
let packagedSeedRoot: string;

function openSources(root: string, signal: AbortSignal) {
  return createDesktopCreationResourceSources({
    root, resourcesRoot: resolve("resources"), now: () => "2026-10-23T00:00:00Z", signal,
    policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) },
  });
}

beforeAll(async () => {
  packagedSeedRoot = await mkdtemp(join(tmpdir(), "onepix-managed-discovery-packaged-"));
  await openSources(packagedSeedRoot, AbortSignal.timeout(150_000));
}, 180_000);
afterAll(async () => {
  if (packagedSeedRoot) await rm(packagedSeedRoot, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "onepix-managed-discovery-")); roots.push(root);
  // Every case opens its own copy of the original package before creating owner records.
  await cp(packagedSeedRoot, root, { recursive: true, mode: constants.COPYFILE_FICLONE });
  const host = await openSources(root, signal());
  let operation = 0;
  const context = () => ({ ...access, actor: "user" as const, operation_id: `resource_operation_discovery_${++operation}`, timestamp: "2026-10-23T00:00:00Z" });
  const knowledge = host.knowledge;
  async function save(id: string, name: string, stages: import("@onepix/domain").CreationStage[] = []) {
    const identity = { kind: "knowledge" as const, scope, id };
    const saved = unwrapResource(await knowledge.mutate(context(), { schema_version: 1, action: "create", identity, fields: { name, summary: "Caption sources", applicability: { stages, tags: [], languages: [], condition: "" } }, body: { schema_version: 1, subtype: "collection", description: "Use concise captions" }, reason: "Save collection" })).receipt.resource_ref!;
    unwrapResource(await knowledge.mutate(context(), { schema_version: 1, action: "validate", identity, expected_revision: saved.revision, expected_state_revision: 0, reason: "Validate collection" }));
    return saved;
  }
  return { root, host, save, knowledge, context };
}
it("finds relevant knowledge beyond the first managed page without reading or applying content", async () => {
  expect(discovery.readCreationManagedResourceDirectory).toBeDefined();
  const f = await fixture();
  for (let i = 0; i < 4; i++) await f.save(`notes-${String(i).padStart(2, "0")}`, `Unrelated notes ${i}`);
  const wanted = await f.save("pref-z-caption", "Concise captions");
  expect(discovery.readCreationManagedResourceDirectory).toBeDefined();
  const first = await discovery.readCreationManagedResourceDirectory(f.host, access, signal());
  expect(first.items.some(item => item.managed_reference.kind === "resource" && item.managed_reference.ref.id === wanted.id)).toBe(false);
  const directory = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { query: "Concise captions" });
  expect(directory.items.length).toBeLessThanOrEqual(16);
  expect(directory.items).toContainEqual(expect.objectContaining({ managed_reference: { kind: "resource", ref: wanted }, status: "discovered", automatic_candidate: true }));
  expect(directory.coverage).toContainEqual(expect.objectContaining({ kind: "knowledge", query: "Concise captions", total_count: 1 }));
  expect(directory.items.every(item => item.status === "discovered")).toBe(true);
  const natural = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { query: "Please create a film with concise captions" });
  expect(natural.items).toContainEqual(expect.objectContaining({ managed_reference: { kind: "resource", ref: wanted }, automatic_candidate: true }));
  const chinese = await f.save("pref-zz-chinese", "简短字幕");
  const chinesePage = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { query: "请制作一个使用简短字幕的视频" });
  expect(chinesePage.items).toContainEqual(expect.objectContaining({ managed_reference: { kind: "resource", ref: chinese }, automatic_candidate: true }));
  expect(chinesePage.coverage).toContainEqual(expect.objectContaining({ kind: "knowledge", query: "简短字幕", total_count: 1 }));
  const named = await f.save("pref-zzz-named", "制作一个梦的视频");
  const exactName = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { query: "制作一个梦的视频" });
  expect(exactName.items).toContainEqual(expect.objectContaining({ managed_reference: { kind: "resource", ref: named }, automatic_candidate: true }));
  expect(exactName.coverage).toContainEqual(expect.objectContaining({ kind: "knowledge", query: "制作一个梦的视频" }));
}, 150_000);
it("continues scoped source pages and honors explicit-null defaults, disablement and exact source choices", async () => {
  expect(discovery.readCreationManagedResourceDirectory).toBeDefined();
  const f = await fixture(), refs: import("@onepix/domain").ResourceRevisionRef[] = [];
  for (let i = 0; i < 5; i++) refs.push(await f.save(`captions-${i}`, `Captions ${i}`));
  const first = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["knowledge"], query: "Captions", limit: 2 });
  const coverage = first.coverage[0]!;
  expect(coverage.next_cursor).toBeDefined();
  const second = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["knowledge"], query: "Captions", limit: 2, cursor: coverage.next_cursor! });
  expect(second.items.map(item => item.managed_reference)).not.toEqual(first.items.map(item => item.managed_reference));
  unwrapResource(await f.knowledge.mutate(f.context(), { schema_version: 1, action: "set_default", change: { slot: { kind: "knowledge", scope, purpose: "creation" }, expected_revision: null, target: null }, reason: "Disable automatic context" }));
  const suppressed = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["knowledge"], query: "Captions", limit: 2 });
  expect(suppressed.items.every(item => !item.automatic_candidate && item.candidate_reason === "automatic_context_suppressed")).toBe(true);
  const state = unwrapResource(await f.knowledge.get(access, {kind:"knowledge",id:refs[0]!.id,scope}))!;
  unwrapResource(await f.knowledge.mutate(f.context(), { schema_version: 1, action: "set_enabled", identity: {kind:"knowledge",id:refs[0]!.id,scope}, expected_revision: 0, expected_state_revision: state.state.state_revision, enabled: false, reason: "Disable collection" }));
  const disabled = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["knowledge"], query: "Captions", limit: 16 });
  expect(disabled.items.find(item => item.managed_reference.kind === "resource" && item.managed_reference.ref.id === refs[0]!.id)).toMatchObject({ ready: false, automatic_candidate: false });
  const selected = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["knowledge"], selections: { knowledge: [{ kind: "knowledge", id: "some-explicit-choice", scope, revision: 0, digest: "a".repeat(64) }], skills: [] } });
  expect(selected.items.every(item => !item.automatic_candidate)).toBe(true);
  const explicitRef = selected.items.find(item => item.ready && item.managed_reference.kind === "resource" && item.managed_reference.ref.id === refs[1]!.id)?.managed_reference;
  if (explicitRef?.kind !== "resource") throw Error("ready resource expected");
  const explicit = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["knowledge"], selections: { knowledge: [{...explicitRef.ref,kind:"knowledge"}], skills: [] } });
  expect(explicit.items.find(item => item.managed_reference.kind === "resource" && item.managed_reference.ref.id === explicitRef.ref.id)).toMatchObject({ automatic_candidate: true });
  const { creationFixture } = await import("../../../../packages/application/test/creation-fixture.js");
  const { taskSessionSchema } = await import("@onepix/domain");
  const task = taskSessionSchema.parse({ schema_version: 1, task_session_id: `task_session_${"n".repeat(26)}`, kind: "agent", phase: "draft", revision: 0, created_at: "2026-10-23T00:00:00Z", updated_at: "2026-10-23T00:00:00Z", display_title: "Caption film", output_policy: "global", agent_session_ids: [], run_task_ids: [] });
  const source = unwrapResource(await f.host.repositories.knowledge.readRevision(access, explicitRef.ref))!;
  const from = creationFixture(), binding = { ref: explicitRef.ref, dependencies: source.metadata.dependencies };
  const proposed = { ...from, revision: from.revision + 1, resource_bindings: [binding] };
  await expect(discovery.validateCreationResourceBindings(f.host, task, from, proposed, signal())).rejects.toThrow("creation_resource_automatic_context_suppressed");
  await expect(discovery.validateCreationResourceBindings(f.host, task, { ...from, resource_bindings: [binding] }, proposed, signal())).resolves.toBeUndefined();
  const chosen = taskSessionSchema.parse({ ...task, agent_composition: { schema_version: 3, source_selections: { knowledge: [explicitRef.ref], skills: [] } } });
  await expect(discovery.validateCreationResourceBindings(f.host, chosen, from, proposed, signal())).resolves.toBeUndefined();
},90_000);
it("keeps exact media refs distinct and only suggests selected, available versions within authorized scope", async () => {
  expect(discovery.readCreationManagedResourceDirectory).toBeDefined();
  const f = await fixture();
  const brand = (await f.host.inventory.headers()).find(header => header.metadata.ref.kind === "style" && header.metadata.style_type === "brand")!;
  const styled = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["style"], query: brand.metadata.name, selections: { knowledge: [], skills: [], style: { schema_version: 1, components: { brand: { ...brand.metadata.ref, kind: "style" } } } } });
  const projected = styled.items.find(item => item.managed_reference.kind === "resource" && item.managed_reference.ref.id === brand.metadata.ref.id);
  expect(projected).toBeDefined();
  expect(projected!.candidate_reason).not.toBe("explicit_selection");
  const version = { asset_id: "scene", scope, revision: 2, digest: "d".repeat(64) };
  const row = { version, name: "Scene", kind: "media" as const, view_ids: [], publication_operation_id: "asset_publish_scene", media: [{ kind: "image" as const, media_type: "image/png", byte_count: 20 }], selected: true, availability: "available" as const, exists: true, views_complete: true, adoptable: true, consumer_support: "unknown" as const, assessment: "unassessed" as const };
  const assets = async () => ({ index:0,scopes:[scope],page:{schema_version: 1 as const, items: [row, { ...row, version: { ...version, revision: 1 }, selected: false }, { ...row, version: { ...version, asset_id: "missing" }, availability: "missing" as const, adoptable: false, exists: false }], cursor: null } });
  const page = await discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["media"], assets });
  expect(page.items).toHaveLength(3);
  expect(page.items.find(item => item.automatic_candidate)).toMatchObject({ managed_reference: { kind: "asset", ref: version }, status: "discovered", ready: true });
  expect(page.items.filter(item => item.automatic_candidate)).toHaveLength(1);
  const other = { kind: "project", project_id: `project_${"x".repeat(26)}` } as const;
  await expect(discovery.readCreationManagedResourceDirectory(f.host, access, signal(), { kinds: ["media"], assets: async () => ({ index:0,scopes:[scope],page:{schema_version: 1, items: [{ ...row, version: { ...version, scope: other } }], cursor: null } }) })).rejects.toThrow();
},90_000);

it("uses the bound action stage for actual discovery commands and their continued pages", async () => {
  const f = await fixture();
  const refs = [await f.save("stage-pref-1", "Brief captions one", ["brief"]), await f.save("stage-pref-2", "Brief captions two", ["brief"])];
  const { createCreatorManagedDiscoveryCommands } = await import("../../../../packages/node-engine/src/internal/utility/resources/managed-discovery-commands.js");
  const { AgentCommandRegistry } = await import("@onepix/agent-execution");
  const binding = { resolve: async () => ({ task_session_id: "task_session_" + "s".repeat(26), action: { stage: "brief" as const }, revalidate: async () => {} }) } as unknown as import("../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js").CreationResourceExecutionBinding;
  const definitions = createCreatorManagedDiscoveryCommands({ binding, discover: async (_id, request, active, stage) => discovery.readCreationManagedResourceDirectory(f.host, access, active, { query: request.query, limit: request.limit, stage, ...(request.kind ? { kinds: [request.kind] } : {}), ...(request.cursor ? { cursor: request.cursor } : {}) }) });
  const registry = new AgentCommandRegistry(definitions), ref = { id: "resources.discover", version: "1.0.0" as const }, taskId = "agtask_" + "a".repeat(32);
  const context: import("@onepix/agent-execution").AgentCommandRunContext = { signal: signal(), task: { id: taskId, allocated_write_paths: [], allowed_commands: [ref], depends_on: [], goal: "Find brief preferences", max_retries: 0, max_turns: 2, required_artifact_kinds: [], skill: { id: "script-to-video", version: "1.0.0" }, worker_role: "text" }, autonomy: { allow_safe_local_reads: true, allow_safe_local_writes: false, max_parallel_workers: 1 }, approval: { approval_id: "original-read", bundle_digest: "a".repeat(64), approved_commands: [ref], budget: { max_approval_points: 0, max_cost_microunits: 0, max_time_ms: 10000, max_tool_calls: 2 } } };
  const first = await registry.execute({ schema_version: 1, command: ref, command_id: "cmd_" + "a".repeat(32), task_id: taskId, input: { schema_version: 1, kind: "knowledge", query: "Brief captions", limit: 1 } }, context) as import("@onepix/agent-contracts").CreationManagedResourceDirectory;
  expect(first.items[0]).toMatchObject({ automatic_candidate: true, candidate_reason: "eligible" });
  expect(first.coverage[0]!.next_cursor).toBeDefined();
  const next = await registry.execute({ schema_version: 1, command: ref, command_id: "cmd_" + "b".repeat(32), task_id: taskId, input: { schema_version: 1, kind: "knowledge", query: "Brief captions", limit: 1, cursor: first.coverage[0]!.next_cursor as import("@onepix/agent-contracts").JsonValue } }, context) as import("@onepix/agent-contracts").CreationManagedResourceDirectory;
  expect(next.items[0]).toMatchObject({ automatic_candidate: true, candidate_reason: "eligible" });
  expect([first.items[0]!.managed_reference, next.items[0]!.managed_reference]).toEqual(refs.map(ref => ({ kind: "resource", ref })));
  expect(() => registry.validateInput(ref, { schema_version: 1, kind: "knowledge", stage: "assets" })).toThrow();
},90_000);

it("uses the same semantic search and safe match evidence for automatic media and continuation pages",async()=>{
 const f=await fixture();
 const version={asset_id:"seascape",scope,revision:2,digest:"d".repeat(64)};
 const item={version,name:"B roll",kind:"media" as const,view_ids:[],publication_operation_id:"asset_publish_b",
   media:[{kind:"video" as const,media_type:"video/mp4",byte_count:10}],selected:true,availability:"available" as const,
   exists:true,views_complete:true,adoptable:true,consumer_support:"unknown" as const,assessment:"unassessed" as const,
   match:{score:0.88,terms:["海边","黄昏"]}};
 const assets=async(requests:readonly import("@onepix/domain").AssetCatalogQueryV1[])=>{
   const request=requests[0]!;
   expect(requests.map(item=>item.name)).toEqual(request.cursor?["sunset coast"]:["sunset coast","sunset","coast",undefined]);
   expect(request).toMatchObject({name:"sunset coast",match:"semantic"});
   return {index:0,scopes:[scope],page:{schema_version:1 as const,items:[item],cursor:request.cursor?null:"next"}};
 };
 for(const options of [{},{kinds:["media" as const],cursor:"next"}]){
   const result=await discovery.readCreationManagedResourceDirectory(f.host,access,signal(),{...options,query:"sunset coast",assets});
   expect(result.items.find(row=>row.managed_reference.kind==="asset")).toMatchObject({
     automatic_candidate:true,summary:expect.stringContaining("黄昏"),managed_reference:{kind:"asset",ref:version},
   });
 }
},90_000);
