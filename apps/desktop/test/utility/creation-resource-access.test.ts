import {freshOutputRoot} from "../../../../tests/support/invocation-output.js";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, rm, cp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { currentCreationResourceChoices } from "@onepix/agent-contracts";
import { AgentCommandRegistry, type AgentCommandRunContext } from "@onepix/agent-execution";
import { CreationSessionService, canonicalCreationValue, unwrapResource } from "@onepix/application";
import { taskSessionSchema } from "@onepix/domain";
import { FileCreationSessionStore, FileTaskSessionStore } from "@onepix/persistence";
import { creationFixture } from "../../../../packages/application/test/creation-fixture.js";
import { createDesktopCreationResourceAccess, desktopCreationResourcePolicyKeys } from "../../src/utility/resources/creation-access.js";
import { createDesktopCreationResourceSources } from "../../src/utility/resources/sources.js";
const fixtureCleanupMs = 60_000;
const roots: string[] = [];
afterEach(async ({ task }) => {
  for (const root of roots.splice(0)) {
    if (task.result?.state === "fail") {
      await cp(root, join(freshOutputRoot("creation-resource-access-failed"), root.split("/").pop()!), { recursive: true });
    }
    await rm(root, { recursive: true, force: true });
  }
}, fixtureCleanupMs);
const now = () => "2026-09-10T00:00:00.000Z";
const bundledResourcesRoot = resolve("resources");
const ownerDeadlineMs = 240_000;
const fixtureTimeoutMs = ownerDeadlineMs + 30_000;
let packagedSeedRoot: string | undefined;
beforeAll(async () => {
  packagedSeedRoot = await mkdtemp(join(tmpdir(), "onepix-creation-access-seed-"));
  await createDesktopCreationResourceSources({
    root: packagedSeedRoot, resourcesRoot: bundledResourcesRoot, now,
    policyKeys: desktopCreationResourcePolicyKeys, signal: AbortSignal.timeout(ownerDeadlineMs),
  });
}, fixtureTimeoutMs);
afterAll(async () => {
  if (packagedSeedRoot) await rm(packagedSeedRoot, { recursive: true, force: true });
}, fixtureCleanupMs);
const id = `task_session_${"a".repeat(26)}`;
const project = `project_${"b".repeat(26)}`;
const hash = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
async function setup(resourcesRoot = bundledResourcesRoot) {
  const signal = AbortSignal.timeout(ownerDeadlineMs);
  const root = await mkdtemp(join(tmpdir(), "onepix-creation-access-")); roots.push(root);
  if (resourcesRoot === bundledResourcesRoot) {
    if (!packagedSeedRoot) throw Error("Packaged resource fixture is unavailable");
    await cp(packagedSeedRoot, root, { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
  const metadata = new FileTaskSessionStore(root);
  const sessions = new CreationSessionService({store:new FileCreationSessionStore(root),clock:{now:()=>new Date(now())}});
  const state = await sessions.create({task_session_id:id,scope:"project",project_id:project,document:creationFixture(),execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0});
  await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:now(),updated_at:now(),display_title:"Film",output_policy:"global",project_id:project,agent_session_ids:[],run_task_ids:[]}),null);
  const options = {root,resourcesRoot,metadata,sessions,now};
  const access = createDesktopCreationResourceAccess(options);
  return { root, state, options, access, signal, initialize: () => access.initialize(signal, signal) };
}
it("shares real sources across concurrent command registration and reads live resources through the registry", async () => {
  const app = await setup();
  await app.initialize();
  const pending = app.access.commands(app.state.session);
  app.state.session.project_id = `project_${"c".repeat(26)}`;
  app.options.root = join(app.root,"retargeted");
  app.options.resourcesRoot = "/missing";
  const [commands,first,second] = await Promise.all([pending,app.access.sources(),app.access.sources()]);
  expect(first).toBe(second);
  const registry = new AgentCommandRegistry(commands);
  const refs = commands.map(command=>({id:command.id,version:command.version}));
  const context: AgentCommandRunContext = {
    signal:app.signal,
    task:{id:`agtask_${hash(id).slice(0,32)}`,goal:"读取创作资料",allowed_commands:refs,allocated_write_paths:[],depends_on:[],max_retries:0,max_turns:2,required_artifact_kinds:[],skill:{id:"creator",version:"1.0.0"},worker_role:"creator"},
    autonomy:{allow_safe_local_reads:true,allow_safe_local_writes:false,max_parallel_workers:1},
    approval:{approval_id:"existing",approved_commands:[],bundle_digest:"a".repeat(64),budget:{max_tool_calls:0,max_time_ms:0,max_cost_microunits:0,max_approval_points:0}},
  };
  const identity = {kind:"knowledge",id:"knowledge.current",scope:{kind:"project",project_id:project}} as const;
  const created = unwrapResource(await first.knowledge.mutate({actor:"user",task_scope:identity.scope,allow_global:true,operation_id:"resource_operation_live_source",timestamp:now()}, {schema_version:1,action:"create",identity,fields:{name:"项目资料",summary:"实时读取",applicability:{stages:[],tags:[],languages:[],condition:""}},body:{schema_version:1,subtype:"collection",description:"刚保存的素材"},reason:"测试当前资料"}));
  const ref = created.receipt.resource_ref!;
  const result = await registry.executeCreation({schema_version:1,task_id:context.task.id,command_id:`cmd_${"b".repeat(32)}`,command:{id:"resources.read",version:"1.0.0"},input:{ref,offset:0,limit:65536}},context,false);
  expect(result).toMatchObject({status:"succeeded",output:{status:"ok",value:{ref,text:expect.stringContaining("刚保存的素材")}}});
  expect(commands.every(command=>command.sideEffect==="local-read")).toBe(true);
  expect(await app.access.sources()).toBe(first);
}, fixtureTimeoutMs);
it("only explicit initialization retries failure; read requests never initialize", async () => {
  const root = await mkdtemp(join(tmpdir(),"onepix-retry-packages-")); roots.push(root);
  const destination = join(await realpath(root),"resources");
  const app = await setup(destination);
  await expect(app.access.sources()).rejects.toThrow("creation_resources_not_initialized");
  const first = app.initialize();
  expect(app.initialize()).toBe(first);
  await expect(first).rejects.toThrow();
  await cp(bundledResourcesRoot, destination, { recursive: true, mode: constants.COPYFILE_FICLONE });
  await expect(app.access.sources()).rejects.toThrow("creation_resources_not_initialized");
  const recovered = await app.initialize();
  expect(await app.access.sources()).toBe(recovered);
}, fixtureTimeoutMs);
it("observes exact packaged intent before owner publication with a separately pinned neutral rendering fallback for deliberate null",async()=>{
 const app=await setup(),host=await app.initialize();
 const task=(await app.options.metadata.get(id))!;
 const exact=(await host.inventory.headers()).find(item=>item.metadata.ref.kind==="style"&&item.metadata.ref.id==="onepix-neutral")!.metadata.ref;
 const observation=await app.access.observe({...task,agent_composition:{schema_version:2,source_selections:{knowledge:[],skills:[],styles:[{...exact,kind:"style"}]}}},app.signal);
 expect(currentCreationResourceChoices(observation).find(choice=>choice.request.kind==="exact")?.observation.selection?.ref).toEqual(exact);
 expect(observation.rendering_fallback).toBeNull();expect((await host.inventory.read(exact))?.state.state_revision).toBe(0);
 expect(observation).toMatchObject({style_pins:expect.arrayContaining([exact,expect.objectContaining({id:"onepix-neutral.layout"}),expect.objectContaining({id:"onepix-neutral.brand"})])});
 const {StyleResourceOwner}=await import("@onepix/library-management");
 const owner=new StyleResourceOwner({...host.ownerDependencies.style,files:host.files,bytesDigest:host.bytesDigest,validation:{validate:async()=>{throw Error("Observation must not validate");}}});
 unwrapResource(await owner.mutate({actor:"user",task_scope:{kind:"project",project_id:project},allow_global:true,operation_id:"resource_operation_style_null",timestamp:now()},{schema_version:1,action:"set_default",change:{slot:{kind:"style",scope:{kind:"project",project_id:project},purpose:"creation"},expected_revision:null,target:null},reason:"Suppress automatic Style guidance"}));
 const fallback=await app.access.observe(task,app.signal);
 expect(fallback.rendering_fallback?.id).toBe("onepix-neutral");
 const style=fallback.choices.find(choice=>choice.request.kind==="default"&&choice.request.resource_kind==="style")!;
 expect(style.observation.automatic_context_suppressed).toBe(true);expect(style.observation.observations).toHaveLength(1);
}, fixtureTimeoutMs);
it("rejects a retired exact skill before observing an intent for publication", async () => {
  const app = await setup(), host = await app.initialize();
  const task = (await app.options.metadata.get(id))!;
  const current = (await host.inventory.headers()).find(item => item.metadata.ref.kind === "skill" && item.metadata.ref.id === "short-drama")!.metadata.ref;
  const selection = (digest: string) => ({
    ...task,
    agent_composition: { schema_version: 3 as const, source_selections: { knowledge: [], skills: [{ ...current, kind: "skill" as const, digest }] } },
  });
  const ready = await app.access.observe(selection(current.digest), app.signal);
  expect(currentCreationResourceChoices(ready).find(choice => choice.observation.selection?.ref.kind === "skill")?.observation.selection?.ref).toEqual(current);
  await expect(app.access.observe(selection("0".repeat(64)), app.signal)).rejects.toMatchObject({ code: "SKILL_SELECTION_UNAVAILABLE" });
}, fixtureTimeoutMs);
it("builtin autonomy: directory and adopted exact resources survive restart with explicit priority",async()=>{
 const f=await setup(),host=await f.initialize(),scope={kind:"project" as const,project_id:project};
 const directory=await f.access.directory(scope,f.signal);
 expect(directory.items.length).toBeGreaterThan(0);expect(directory.items.length).toBeLessThanOrEqual(16);
 expect(directory.next_cursor).toBeDefined();expect(JSON.stringify(directory)).not.toContain('"markdown":');
 const headers=await host.inventory.headers(),knowledge=headers.find(item=>item.metadata.ref.id==="brief.outcome")!.metadata.ref,skill=headers.find(item=>item.metadata.ref.kind==="skill"&&item.metadata.ref.id==="script-to-video")!.metadata.ref;
 const knowledgeDependencies=headers.find(item=>item.metadata.ref.id===knowledge.id)!.metadata.dependencies;
 const task=(await f.options.metadata.get(id))!,from=f.state.document,document={...from,revision:from.revision+1,resource_bindings:[{ref:knowledge,dependencies:knowledgeDependencies},{ref:skill}]};
 await expect(f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:knowledge}]},new AbortController().signal)).rejects.toThrow("creation_resource_dependency_mismatch");
 await f.access.validateBindings(task,from,document,new AbortController().signal);
 const resolved=await f.access.resolve(task,{purpose:"context",stage:"brief",boundResources:document.resource_bindings});
 expect(resolved.pages.some(page=>page.ref.digest===knowledge.digest&&page.source.kind==="knowledge_section")).toBe(true);
 expect(resolved.pages.some(page=>page.ref.digest===skill.digest&&page.source.kind==="skill_file")).toBe(true);
 const restarted=createDesktopCreationResourceAccess(f.options);await restarted.initialize(f.signal,f.signal);
 expect((await restarted.resolve(task,{purpose:"context",stage:"brief",boundResources:document.resource_bindings})).pages).toEqual(resolved.pages);
 const {rebindCreationStyles}=await import("../../src/utility/task-session/creation-resources.js");
 expect(rebindCreationStyles(document,resolved).resource_bindings).toEqual(expect.arrayContaining(document.resource_bindings));
 const explicit={...task,agent_composition:{schema_version:3 as const,source_selections:{knowledge:[{...knowledge,kind:"knowledge" as const}],skills:[],style:{schema_version:1 as const,preset:null}}}};
 const style=headers.find(item=>item.metadata.ref.id==="onepix-neutral")!.metadata.ref;
 await expect(f.access.validateBindings(explicit,from,{...document,resource_bindings:[{ref:style}]},new AbortController().signal)).rejects.toThrow("creation_resource_explicit_selection");
 const otherStyle=headers.find(item=>item.metadata.ref.kind==="style"&&item.metadata.style_type==="preset"&&item.metadata.ref.id!==style.id)!.metadata.ref;
 const {resolveCreationStylePins}=await import("../../src/utility/task-session/creation-resources.js");
 const wrong=await resolveCreationStylePins(host,{actor:"agent",task_scope:scope,allow_global:true},otherStyle,{schema_version:1,preset:{...style,kind:"style"}});
 await expect(f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:otherStyle,dependencies:wrong.stylePins.filter(pin=>pin.digest!==otherStyle.digest)}],style_selection:wrong.styleSelection},new AbortController().signal)).rejects.toThrow("creation_resource_style_root_mismatch");
 await expect(f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:style},{ref:otherStyle}]},new AbortController().signal)).rejects.toThrow("creation_resource_style_root_mismatch");
 await expect(f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:otherStyle}],style_selection:{schema_version:1,preset:null}},new AbortController().signal)).rejects.toThrow("creation_resource_style_root_mismatch");
 const clean=await resolveCreationStylePins(host,{actor:"agent",task_scope:scope,allow_global:true},style,{schema_version:1,preset:null});
 await f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:style,dependencies:clean.stylePins.filter(pin=>pin.digest!==style.digest)}],style_selection:clean.styleSelection},new AbortController().signal);
 const altered={...knowledge,digest:"0".repeat(64)};
 await expect(f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:altered}]},new AbortController().signal)).rejects.toThrow();
 const other={...knowledge,scope:{kind:"project" as const,project_id:`project_${"c".repeat(26)}`}};
 await expect(f.access.validateBindings(task,from,{...document,resource_bindings:[{ref:other}]},new AbortController().signal)).rejects.toThrow();
 const abort=new AbortController();abort.abort();await expect(f.access.directory(scope,abort.signal)).rejects.toThrow();
}, fixtureTimeoutMs);
