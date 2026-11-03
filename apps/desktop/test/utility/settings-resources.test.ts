import { expect, it as originalIt, vi } from "vitest";
import { installCleanupNativeEvidence, runCleanupOwnerOperation } from "../../../../tests/support/configuration-cleanup-native-evidence.js";


let activeRoot: string;
let currentEvidence: Awaited<ReturnType<typeof installCleanupNativeEvidence>>;
function it(name: string, body: () => unknown | Promise<unknown>, _originalTimeout?: number) {
  originalIt(name, async () => {
    currentEvidence = await installCleanupNativeEvidence("settings-resource-cleanup");
    activeRoot = currentEvidence.path;
    await runCleanupOwnerOperation(currentEvidence, async () => { await body(); }, { deadline_ms: 180_000 });
  }, 240_000);
}
async function retainRoot(root: string) {
  await currentEvidence.record({ event: "retained_source_fixture", root });
}

import { resourceDescriptor } from "../task-resource-fixtures.js";
import * as contracts from "@onepix/contracts";
import { styleAssetBodySchema } from "@onepix/domain";

it("accepts scoped human settings intents without renderer authority or fabricated evidence", () => {
  const schema = (contracts as any).settingsResourceRequestSchema;
  expect(schema).toBeDefined();
  const input = { target: { kind: "workspace" }, action: { kind: "save_memory", id: "preference.concise", expected_revision: null, fields: { name: "Concise", summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } }, preference_key: "concise", content: "Always use concise explanations" } };
  expect(schema.safeParse(input).success).toBe(true);
  for (const hostile of [{ actor: "user" }, { operation_id: "resource_operation_forged" }, { grants: [] }, { scope: { kind: "global" } }]) expect(schema.safeParse({ ...input, ...hostile }).success).toBe(false);
  for (const hostile of [{ evidence: [{ kind: "user_edit" }] }, { system_protected: true }, { basis: "explicit" }]) expect(schema.safeParse({ ...input, action: { ...input.action, ...hostile } }).success).toBe(false);
});

it("accepts bounded Style and Skill settings reads and source saves without caller authority", () => {
  const schema = contracts.settingsResourceRequestSchema;
  const scope = { kind: "global" as const };
  const fields = { name: "Custom", summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } };
  for (const kind of ["style", "skill"] as const) {
    const ref = { kind, id: `${kind}.custom`, scope, revision: 0, digest: "a".repeat(64) };
    expect(schema.safeParse({ target: { kind: "workspace" }, action: { kind: "list", resource_kind: kind, query: "", lifecycle: "live" } }).success).toBe(true);
    expect(schema.safeParse({ target: { kind: "workspace" }, action: { kind: "get", identity: { kind, id: ref.id, scope } } }).success).toBe(true);
    expect(schema.safeParse({ target: { kind: "workspace" }, action: { kind: "read", page: { ref, offset: 0, limit: 65536 } } }).success).toBe(true);
    expect(schema.safeParse({ target: { kind: "workspace" }, action: { kind: "set_default", resource_kind: kind, expected_revision: null, target: ref } }).success).toBe(true);
    expect(schema.safeParse({ target: { kind: "workspace" }, action: { kind: `save_${kind}`, id: ref.id, expected_revision: null, fields, body: {}, actor: "user" } }).success).toBe(false);
  }
});

it("reads exact packaged Style and Skill revisions from creator sources", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
  const { executeSettingsResource } = await import("../../src/utility/resources/settings-service.js");
  const { MemoryResourceOwner } = await import("@onepix/library-management");
  const root = await mkdtemp(join(activeRoot, "onepix-settings-style-skill-read-"));
  try {
    const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot: resolve("resources"), policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) } });
    const memory = new MemoryResourceOwner({ ...host.ownerDependencies.memory, evidence: { resolve: async () => undefined }, publications: host.repositories.memory });
    const context = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_settings_exact_read", timestamp: "2026-09-12T00:00:00Z" };
    const headers = await host.inventory.headers();
    for (const kind of ["style", "skill"] as const) {
      const ref = headers.find(item => item.metadata.ref.kind === kind && (kind !== "style" || item.metadata.ref.id === "onepix-neutral"))?.metadata.ref;
      expect(ref).toBeDefined();
      const get = await executeSettingsResource({ host, memory, context, action: { kind: "get", identity: { kind, id: ref!.id, scope: ref!.scope } }, check: async () => {} });
      expect(get).toMatchObject({ kind: "get", descriptor: { ref }, body_summary: { subtype: kind } });
      const read = await executeSettingsResource({ host, memory, context, action: { kind: "read", page: { ref: ref!, offset: 0, limit: 65536 } }, check: async () => {} });
      expect(read).toMatchObject({ kind: "read", page: { ref } });
      if (read.kind !== "read") throw Error("read");
      const body = JSON.parse(read.page.text);
      if (kind === "skill") expect(body).toHaveProperty("manifest");
      else expect(styleAssetBodySchema.parse(body)).toMatchObject({ schema_version: 2, style_type: "preset", spec: { layout: { kind: "style" }, brand: { kind: "style" } } });
    }
  } finally { await retainRoot(root); }
}, 60000);

it("commits custom Style and Skill candidates through their shared typed owners", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
  const { executeSettingsResource } = await import("../../src/utility/resources/settings-service.js");
  const { MemoryResourceOwner, SkillResourceOwner, StyleResourceOwner } = await import("@onepix/library-management");
  const { unwrapResource } = await import("@onepix/application");
  const { source } = await import("../../../../packages/resources/test/style-profile-fixture.js");
  const root = await mkdtemp(join(activeRoot, "onepix-settings-style-skill-save-"));
  try {
    const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot: resolve("resources"), policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) } });
    const memory = new MemoryResourceOwner({ ...host.ownerDependencies.memory, evidence: { resolve: async () => undefined }, publications: host.repositories.memory });
    const skill = new SkillResourceOwner({ ...host.ownerDependencies.skill, files: host.files, bytesDigest: host.bytesDigest, runtime: { snapshot: async () => { throw Error("save must not run Skill evaluation"); } } });
    const style = new StyleResourceOwner({ ...host.ownerDependencies.style, files: host.files, bytesDigest: host.bytesDigest, validation: { validate: async () => { throw Error("save must not claim preview readiness"); } } });
    const context = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_settings_style", timestamp: "2026-09-12T00:00:00Z" };
    const fields = { name: "Custom", summary: "A candidate", applicability: { stages: ["script" as const], tags: [], languages: [], condition: "" } };
    const styleBody = source().body;
    const savedStyle = await executeSettingsResource({ host, memory, owners: { skill, style }, context, action: { kind: "save_style", id: "style.custom", expected_revision: null, fields, body: styleBody }, check: async () => {} });
    expect(savedStyle).toMatchObject({ kind: "mutation", outcome: { receipt: { resource_ref: { id: "style.custom", kind: "style", revision: 0 } } } });
    const currentStyle = unwrapResource(await style.get(context, { kind: "style", id: "style.custom", scope: context.task_scope }))!;
    expect(currentStyle.content.body).toEqual(styleBody);
    expect(currentStyle.state.status.effective_ref).toBeNull();
    const skillBody = { schema_version: 1 as const, manifest: { schema_version: 2 as const, id: "skill.custom", version: "1.0.0", description: "Edit text", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 2, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: "---\nname: skill.custom\ndescription: Edit text\n---\nEdit the supplied text.", files: [], resource_dependencies: [], examples: [{ id: "case.one", input: "Original", execution: { kind: "text" as const }, criteria: [{ id: "criterion.one", instruction: "Preserves the original fact" }] }] };
    const savedSkill = await executeSettingsResource({ host, memory, owners: { skill, style }, context: { ...context, operation_id: "resource_operation_settings_skill" }, action: { kind: "save_skill", id: "skill.custom", expected_revision: null, fields, body: skillBody }, check: async () => {} });
    expect(savedSkill).toMatchObject({ kind: "mutation", outcome: { receipt: { resource_ref: { id: "skill.custom", kind: "skill", revision: 0 } } } });
    expect(unwrapResource(await skill.get(context, { kind: "skill", id: "skill.custom", scope: context.task_scope }))!.content.body).toEqual(skillBody);
    const { DesktopTaskResourceService } = await import("../../src/utility/resources/task-selection-service.js");
    const events: contracts.UtilityEvent[] = [];
    const route = new DesktopTaskResourceService({ sources: async () => host, resolve: async () => context.task_scope, settingsEvidence: { resolve: async () => undefined }, settingsOwners: async () => ({ skill, style }), emit: event => events.push(event) });
    await route.handle({ schema_version: 1, type: "task-resources.request", request_id: `task_resource_request_${"q".repeat(26)}`, operation_id: "resource_operation_settings_style_live", timestamp: context.timestamp, scope: context.task_scope, input: { kind: "settings", target: { kind: "workspace" }, action: { kind: "save_style", id: "style.live", expected_revision: null, fields, body: styleBody } } });
    expect(events.at(-1)).toMatchObject({ type: "task-resources.result", result: { kind: "settings", value: { kind: "mutation", outcome: { receipt: { resource_ref: { kind: "style", id: "style.live" } } } } } });
    route.dispose();
  } finally { await retainRoot(root); }
}, 60000);

it("reads and durably cancels only an originally admitted human Style preview effect", async () => {
  const { mkdtemp, realpath } = await import("node:fs/promises");
  const { join, resolve } = await import("node:path");
  const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
  const { executeSettingsResource } = await import("../../src/utility/resources/settings-service.js");
  const { FileSettingsEffectControl, settingsEffectAdmissionDigest } = await import("../../src/utility/resources/settings-effect-control.js");
  const { MemoryResourceOwner, StyleResourceOwner } = await import("@onepix/library-management");
  const { unwrapResource } = await import("@onepix/application");
  const { source } = await import("../../../../packages/resources/test/style-profile-fixture.js");
  const root = await realpath(await mkdtemp(join(activeRoot, "onepix-settings-style-cancel-")));
  try {
    const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
    const memory=new MemoryResourceOwner({...host.ownerDependencies.memory,evidence:{resolve:async()=>undefined},publications:host.repositories.memory});
    const style=new StyleResourceOwner({...host.ownerDependencies.style,files:host.files,bytesDigest:host.bytesDigest,validation:{validate:async()=>({state:"passed",issues:[]})},projections:{reconcile:async(_ctx,content)=>({status:"ok",value:{ref:content.metadata.ref,state:"pending",issues:["Rendering continues"]}})}});
    const scope={kind:"global" as const},identity={kind:"style" as const,id:"style.cancel",scope},context=(id:string)=>({actor:"user" as const,task_scope:scope,allow_global:true,operation_id:`resource_operation_${id}`,timestamp:"2026-09-27T00:00:00Z"});
    const fields={name:"Cancelable",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}};
    unwrapResource(await style.mutate(context("style-source"),{schema_version:1,action:"create",identity,fields,body:source().body,reason:"Save source"}));
    unwrapResource(await style.mutate(context("style-validation"),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate source"}));
    const validated=unwrapResource(await style.get(context("style-read"),identity))!;
    const effect=context("style-preview-original");
    unwrapResource(await style.mutate(effect,{schema_version:1,action:"rebuild_projection",identity,expected_revision:0,expected_state_revision:validated.state.state_revision,reason:"Preview source"}));
    const admission=unwrapResource(await host.ownerDependencies.style.admissions.readOriginal(effect,effect.operation_id))!;
    const control=new FileSettingsEffectControl(root);
    await control.establish({kind:"style",operation_id:effect.operation_id,intent_digest:admission.intent_digest,admission_digest:settingsEffectAdmissionDigest(admission)});
    const input={host,memory,effectControl:control,context:context("settings-status"),check:async()=>{}};
    expect(await executeSettingsResource({...input,action:{kind:"effect_status",resource_kind:"style",effect_operation_id:effect.operation_id}})).toMatchObject({kind:"effect_status",phase:"admitted",cancelled:false});
    expect(await executeSettingsResource({...input,action:{kind:"cancel_effect",resource_kind:"style",effect_operation_id:effect.operation_id}})).toMatchObject({kind:"effect_status",cancelled:true});
    expect((await new FileSettingsEffectControl(root).read(effect.operation_id))?.cancelled).toBe(true);
    const reopened=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
    expect(await executeSettingsResource({...input,host:reopened,effectControl:new FileSettingsEffectControl(root),action:{kind:"effect_for_resource",identity}})).toMatchObject({kind:"effect_status",effect_operation_id:effect.operation_id,cancelled:true});
    expect(await executeSettingsResource({...input,host:reopened,effectControl:new FileSettingsEffectControl(root),action:{kind:"effect_for_resource",identity:{...identity,id:"style.other"}}})).toEqual({kind:"effect_absent"});
    const render=vi.fn(async(_ctx:typeof effect,content:typeof validated.content)=>({status:"ok" as const,value:{ref:content.metadata.ref,state:"failed" as const,issues:["Renderer unavailable"]}}));
    const failedStyle=new StyleResourceOwner({...host.ownerDependencies.style,files:host.files,bytesDigest:host.bytesDigest,validation:{validate:async()=>({state:"passed",issues:[]})},projections:{reconcile:render}});
    const current=unwrapResource(await failedStyle.get(context("latest-read"),identity))!;
    const failedEffect=context("style-preview-failed");
    expect(unwrapResource(await failedStyle.mutate(failedEffect,{schema_version:1,action:"rebuild_projection",identity,expected_revision:0,expected_state_revision:current.state.state_revision,reason:"Preview source"}))).toMatchObject({settlement:"settled",completion_receipt:{result:{projection:"failed"}}});
    const failedAdmission=unwrapResource(await host.ownerDependencies.style.admissions.readOriginal(failedEffect,failedEffect.operation_id))!;
    await control.establish({kind:"style",operation_id:failedEffect.operation_id,intent_digest:failedAdmission.intent_digest,admission_digest:settingsEffectAdmissionDigest(failedAdmission)});
    expect(await executeSettingsResource({...input,host:reopened,effectControl:new FileSettingsEffectControl(root),action:{kind:"effect_for_resource",identity}})).toMatchObject({kind:"effect_status",effect_operation_id:failedEffect.operation_id,phase:"completed",completion_receipt:{result:{projection:"failed"}}});
    expect(render).toHaveBeenCalledTimes(1);
    await expect(executeSettingsResource({...input,context:{...input.context,actor:"agent"},action:{kind:"cancel_effect",resource_kind:"style",effect_operation_id:effect.operation_id}})).rejects.toThrow();
  } finally { await retainRoot(root); }
},60000);

it("loads selected Style and Skill bodies from exact bounded settings pages", async () => {
  const { readSettingsBody } = await import("../../src/renderer/src/features/libraries/ResourceSettingsData.js");
  const { source } = await import("../../../../packages/resources/test/style-profile-fixture.js");
  const refs = ["skill", "style"] as const;
  for (const kind of refs) {
    const ref = { kind, id: `${kind}.sample`, scope: { kind: "global" as const }, revision: 0, digest: "a".repeat(64) };
    const body = kind === "skill" ? { schema_version: 1, manifest: { schema_version: 2, id: ref.id, version: "1.0.0", description: "Edit text", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 2, max_retries: 0, completion_artifact_kinds: ["text"] } }, markdown: `---\nname: ${ref.id}\ndescription: Edit text\n---\nEdit the supplied text.`, files: [], resource_dependencies: [], examples: [{ id: "case.one", input: "Original", execution: { kind: "text" }, criteria: [{ id: "criterion.one", instruction: "Preserves the original fact" }] }] } : source().body;
    const requests: unknown[] = [];
    const api = { settings: async (request: unknown) => {
      requests.push(request);
      return { kind: "settings", value: { kind: "read", page: { ref, text: JSON.stringify(body), offset: 0, total_bytes: JSON.stringify(body).length, format: "json", metadata: { ref }, recorded_state: { ref }, current_state: null } } };
    } } as unknown as import("../../src/preload/api.js").OnePixApi["taskResources"];
    await expect(readSettingsBody(api, ref)).resolves.toHaveProperty(kind === "skill" ? "manifest" : "rules");
    expect(requests).toMatchObject([{ action: { kind: "read", page: { ref, limit: 65536 } } }]);
  }
});


it("publishes real human memory and authored knowledge into creator sources while preserving AI candidates and history", async () => {
  const module = await import("../../src/utility/resources/settings-service.js").catch(() => undefined);
  expect(module?.executeSettingsResource).toBeTypeOf("function");
  const execute = module!.executeSettingsResource;
  const { mkdtemp } = await import("node:fs/promises"), { join, resolve } = await import("node:path");
  const { createDesktopCreationResourceSources } = await import("../../src/utility/resources/sources.js");
  const { MemoryResourceOwner, CreationResourceSourceReader } = await import("@onepix/library-management");
  const { unwrapResource } = await import("@onepix/application");
  const root = await mkdtemp(join(activeRoot, "onepix-settings-"));
  try {
    const host = await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal, root, resourcesRoot: resolve("resources"), policyKeys: { knowledge: "1".repeat(64), style: "2".repeat(64), skill: "3".repeat(64) } });
    const memory = new MemoryResourceOwner({ ...host.ownerDependencies.memory, evidence: { resolve: async () => undefined }, publications: host.repositories.memory });
    const context = { actor: "user" as const, task_scope: { kind: "global" as const }, allow_global: true, operation_id: "resource_operation_settings_human", timestamp: "2026-09-12T00:00:00Z" };
    const fields = { name: "Preference", summary: "", applicability: { stages: [], tags: [], languages: [], condition: "" } };
    let sequence = 0;
    const call = (action: import("@onepix/contracts").SettingsResourceAction, operation_id = `resource_operation_settings_${++sequence}`) => execute({ host, memory, context: { ...context, operation_id }, action, check: async () => {} });
    const intent = { kind: "save_memory" as const, id: "memory.concise", expected_revision: null, fields, preference_key: "concise", content: "Always be concise" };
    const saved = await call(intent, context.operation_id);
    expect(saved.kind).toBe("mutation");
    const identity = { kind: "memory" as const, id: intent.id, scope: context.task_scope };
    const current = unwrapResource(await memory.get(context, identity))!;
    expect(current.content.body).toMatchObject({ basis: "explicit", evidence: [{ kind: "user_edit" }] });
    expect(unwrapResource(await host.repositories.memory.readPublication(context, current.content.metadata.ref))!.actor).toBe("user");
    await call({ kind: "lifecycle", id: identity.id, resource_kind: "memory", action: "validate", expected_revision: 0, expected_state_revision: 0 } as any);
    expect(unwrapResource(await memory.get(context, identity))!.state.status.effective_ref).toEqual(current.content.metadata.ref);
    expect(await call(intent, context.operation_id)).toEqual(saved);
    await expect(call({ ...intent, content: "Different" }, context.operation_id)).rejects.toMatchObject({ failure: { code: "operation_conflict" } });
    const reader = new CreationResourceSourceReader({ toolkit: host.toolkit, bytesDigest: host.bytesDigest });
    expect(unwrapResource(await reader.read(context, { ref: current.content.metadata.ref, source: { kind: "body" }, offset: 0, limit: 65536 })).text).toContain("Always be concise");

    const agentIdentity = { ...identity, id: "memory.inferred" };
    unwrapResource(await memory.mutate({ ...context, actor: "agent", allow_global_write: true, operation_id: "resource_operation_ai_candidate" }, { schema_version: 1, action: "create", identity: agentIdentity, fields, body: { schema_version: 1, preference_key: "tone", content: "Probably prefers a calm tone", basis: "inferred", evidence: [{ kind: "inference", rationale: "Observed style" }], merged_sources: [] }, reason: "Save inferred preference" }));
    const catalog = await call({ kind: "list", resource_kind: "memory", query: "", lifecycle: "all" });
    expect(catalog).toMatchObject({ kind: "list", page: { items: expect.arrayContaining([expect.objectContaining({ ref: expect.objectContaining({ id: agentIdentity.id }), origin: "agent" })]) } });
    await call({ ...intent, id: agentIdentity.id, expected_revision: 0, preference_key: "tone", content: "Probably prefers a calm tone", fields: { ...fields, name: "Renamed candidate" } });
    expect(unwrapResource(await memory.get(context, agentIdentity))!.content.body.basis).toBe("inferred");
    await call({ ...intent, id: agentIdentity.id, expected_revision: 1, preference_key: "tone", content: "Always use a calm tone" });
    expect(unwrapResource(await memory.get(context, agentIdentity))!.content.body).toMatchObject({ basis: "explicit", evidence: [{ kind: "user_edit" }] });
    await expect(call({ ...intent, id: agentIdentity.id, expected_revision: 0 })).rejects.toMatchObject({ failure: { code: "revision_conflict" } });

    const forgedIdentity={...identity,id:"memory.forged"};
    unwrapResource(await memory.mutate({...context,actor:"agent",allow_global_write:true,operation_id:"resource_operation_forged_agent_edit"},{schema_version:1,action:"create",identity:forgedIdentity,fields,body:{schema_version:1,preference_key:"forged",content:"Agent authored text",basis:"explicit",evidence:[{kind:"user_edit"}],merged_sources:[]},reason:"Agent claims an edit"}));
    await call({kind:"lifecycle",resource_kind:"memory",id:forgedIdentity.id,action:"validate",expected_revision:0,expected_state_revision:0});
    expect(unwrapResource(await memory.get(context,forgedIdentity))!.state.status).toMatchObject({effective_ref:null,validation:{state:"failed"}});
    const protectedHeader=(await host.inventory.headers()).find(header=>header.metadata.ref.kind==="knowledge")!;
    await expect(call({kind:"save_collection",id:protectedHeader.metadata.ref.id,expected_revision:null,fields,description:"Shadow builtin"})).rejects.toMatchObject({failure:{code:"protected_resource"}});

    const collection = await call({ kind: "save_collection", id: "knowledge.notes", expected_revision: null, fields, description: "Notes" });
    if (collection.kind !== "mutation") throw Error("mutation");
    const collectionRef = collection.outcome.receipt.resource_ref!;
    await call({ kind: "lifecycle", id: collectionRef.id, resource_kind: "knowledge", action: "validate", expected_revision: 0, expected_state_revision: 0 });
    const document = await call({ kind: "save_document", id: "knowledge.authored", expected_revision: null, fields, collection: { ...collectionRef, kind: "knowledge" }, text: "Original user text 🙂" });
    if (document.kind !== "mutation") throw Error("mutation");
    const documentRef = document.outcome.receipt.resource_ref!;
    const validated = await call({ kind: "lifecycle", id: documentRef.id, resource_kind: "knowledge", action: "validate", expected_revision: 0, expected_state_revision: 0 });
    if (validated.kind !== "mutation") throw Error("mutation");
    await call({ kind: "lifecycle", id: documentRef.id, resource_kind: "knowledge", action: "rebuild_projection", expected_revision: 0, expected_state_revision: (validated.outcome.completion_receipt ?? validated.outcome.receipt).state_revision! });
    const documentBody = unwrapResource(await host.knowledge.readRevision(context, documentRef))!.body;
    expect(documentBody).toMatchObject({ subtype: "document", collection: collectionRef, source: { origin: { kind: "authored" }, usage: { state: "unknown" } }, evidence: { human_reviews: [], authority: { level: "unassessed" } } });
    expect(await call({ kind: "read_section", ref: { ...documentRef, kind: "knowledge" }, section_id: "text", offset: 0, limit: 65536 })).toMatchObject({ page: { text: "Original user text 🙂" } });
    const collectionCurrent = unwrapResource(await host.knowledge.get(context, { kind: "knowledge", id: collectionRef.id, scope: collectionRef.scope }))!;
    await expect(call({ kind: "lifecycle", id: collectionRef.id, resource_kind: "knowledge", action: "trash", expected_revision: 0, expected_state_revision: collectionCurrent.state.state_revision })).rejects.toMatchObject({ failure: { code: "dependency_conflict" } });
    expect(unwrapResource(await host.knowledge.readRevision(context, documentRef))!.body).toEqual(documentBody);
    expect(await call({ kind: "history", identity: agentIdentity })).toMatchObject({ kind: "history", page: { total_count: 3 } });
    await expect(call({ kind: "get", identity: { ...identity, scope: { kind: "project", project_id: `project_${"p".repeat(26)}` } } })).rejects.toMatchObject({ failure: { code: "scope_denied" } });
    const {DesktopTaskResourceService}=await import("../../src/utility/resources/task-selection-service.js");
    const events:contracts.UtilityEvent[]=[];
    const service=new DesktopTaskResourceService({sources:async()=>host,resolve:async()=>context.task_scope,settingsEvidence:{resolve:async()=>undefined},emit:event=>events.push(event)});
    await service.handle({schema_version:1,type:"task-resources.request",request_id:`task_resource_request_${"s".repeat(26)}`,operation_id:"resource_operation_settings_live_read",timestamp:context.timestamp,scope:context.task_scope,input:{kind:"settings",target:{kind:"workspace"},action:{kind:"get",identity:agentIdentity}}});
    expect(events.at(-1)).toMatchObject({type:"task-resources.result",result:{kind:"settings",value:{kind:"get",descriptor:{ref:{id:agentIdentity.id,revision:2}},body_summary:{subtype:"memory"}}}});
    service.dispose();

  } finally { await retainRoot(root); }
}, 60000);


it("preserves imported document provenance on rename and records exact prior-source lineage on deliberate text edits",async()=>{
 const {mkdtemp}=await import("node:fs/promises"),{join,resolve}=await import("node:path");
 const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js"),{importKnowledgeFile}=await import("../../src/utility/resources/task-selection.js"),{executeSettingsResource}=await import("../../src/utility/resources/settings-service.js");
 const {MemoryResourceOwner}=await import("@onepix/library-management"),{unwrapResource}=await import("@onepix/application");const root=await mkdtemp(join(activeRoot,"onepix-settings-rename-"));
 try{
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
  const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_rename_import",timestamp:"2026-09-12T00:00:00Z"};
  const memory=new MemoryResourceOwner({...host.ownerDependencies.memory,evidence:{resolve:async()=>undefined},publications:host.repositories.memory});
  const imported=await importKnowledgeFile({host,context,source:{display_name:"Original.md",base64:Buffer.from("# Imported\nOriginal source text").toString("base64")},check:async()=>{},signal:new AbortController().signal});
  const original=unwrapResource(await host.knowledge.readRevision(context,imported.ref))!;if(original.body.subtype!=="document")throw Error("document");
  const fields={name:"Renamed import",summary:"Metadata only",applicability:original.metadata.applicability};
  const action={kind:"save_document" as const,id:imported.ref.id,expected_revision:0,fields,collection:{...original.body.collection,kind:"knowledge" as const},text:"# Imported\nOriginal source text"};
  const renamed=await executeSettingsResource({host,memory,context:{...context,operation_id:"resource_operation_rename_metadata"},action,check:async()=>{}});if(renamed.kind!=="mutation")throw Error("mutation");
  const renamedVersion=unwrapResource(await host.knowledge.readRevision(context,renamed.outcome.receipt.resource_ref!))!;
  expect(renamedVersion.body).toEqual(original.body);
  expect(await executeSettingsResource({host,memory,context:{...context,operation_id:"resource_operation_rename_metadata"},action,check:async()=>{}})).toEqual(renamed);
  const edited=await executeSettingsResource({host,memory,context:{...context,operation_id:"resource_operation_edit_import"},action:{...action,expected_revision:1,text:"Deliberately rewritten text"},check:async()=>{}});if(edited.kind!=="mutation")throw Error("mutation");
  const editedVersion=unwrapResource(await host.knowledge.readRevision(context,edited.outcome.receipt.resource_ref!))!;if(editedVersion.body.subtype!=="document")throw Error("document");
  expect(editedVersion.body.source.origin).toMatchObject({kind:"authored",description:expect.stringContaining(renamedVersion.metadata.ref.digest)});
  expect(editedVersion.body.source.origin).toMatchObject({description:expect.stringContaining(original.body.source.snapshot.digest)});
  expect(editedVersion.body.source.usage).toEqual(original.body.source.usage);
  expect(await executeSettingsResource({host,memory,context:{...context,operation_id:"resource_operation_rename_metadata"},action,check:async()=>{}})).toEqual(renamed);
  expect(unwrapResource(await host.knowledge.readRevision(context,imported.ref))!.body).toEqual(original.body);
 } finally {await retainRoot(root);}
},60000);


it("bounds exact creator trial proof in a Skill detail response without renderer execution authority",()=>{
 const ref={kind:"skill" as const,id:"method.proof",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)};
 const value={kind:"get",descriptor:{...resourceDescriptor(ref.id,"skill","Proof",0),ref},body_summary:{subtype:"skill"},skill_trials:[{schema_version:1,trial_id:"trial_"+"a".repeat(32),candidate_ref:ref,state:"passed",issues:[],evidence:[{action_event_id:"original-action",command:"workspace.write",status:"succeeded"}]}]};
 expect(contracts.settingsResourceValueSchema.safeParse(value).success).toBe(true);
 expect(contracts.settingsResourceValueSchema.safeParse({...value,skill_trials:[{...value.skill_trials[0],candidate_ref:{...ref,revision:1}}]}).success).toBe(false);
 expect(contracts.settingsResourceValueSchema.safeParse({...value,descriptor:null}).success).toBe(false);
 expect(contracts.settingsResourceValueSchema.safeParse({...value,skill_trials:Array(17).fill(value.skill_trials[0])}).success).toBe(false);
 expect(contracts.settingsResourceValueSchema.safeParse({...value,skill_trials:[{...value.skill_trials[0],grants:["write"]}]}).success).toBe(false);
});

it("keeps a saved Skill detail readable when its retained original trial task is missing",async()=>{
 const {mkdtemp}=await import("node:fs/promises"),{join,resolve}=await import("node:path");
 const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js");
 const {executeSettingsResource}=await import("../../src/utility/resources/settings-service.js");
 const {FileSkillEvaluationTrialStore}=await import("@onepix/persistence");
 const {MemoryResourceOwner}=await import("@onepix/library-management");
 const root=await mkdtemp(join(activeRoot,"skill-detail-missing-history-"));
 try{
  const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"1".repeat(64),style:"2".repeat(64),skill:"3".repeat(64)}});
  const candidate=(await host.inventory.headers()).find(header=>header.metadata.ref.kind==="skill"&&header.metadata.ref.id==="web-research")!.metadata.ref;
  const trial={schema_version:1,trial_id:"trial_"+"a".repeat(32),admission_operation_id:"resource_operation_retained_trial",task_session_id:"task_session_"+"b".repeat(26),original_owner_digest:"1".repeat(64),continuation_id:"missing-original",action_event_id:"original-trial-action",action_operation_id:"original-trial-operation",document_revision:0,candidate_state_revision:0,scope:{kind:"global" as const},candidate_ref:candidate,bundle_digest:"2".repeat(64),examples_digest:"3".repeat(64),dependency_digest:"4".repeat(64),policy_digest:"5".repeat(64),model_digest:"6".repeat(64),availability_digest:"7".repeat(64),page_digest:"8".repeat(64),admitted_at:"2026-09-09T00:00:00Z",deadline_at:"2026-09-09T00:05:00Z"};
  const context={actor:"user" as const,task_scope:trial.scope,allow_global:true,operation_id:"resource_operation_read_missing_proof",timestamp:"2026-09-09T00:01:00Z"};
  const memory=new MemoryResourceOwner({...host.ownerDependencies.memory,evidence:{resolve:async()=>undefined},publications:host.repositories.memory});
  const original=await executeSettingsResource({host,memory,context,action:{kind:"get",identity:{kind:"skill",id:candidate.id,scope:candidate.scope}},check:async()=>{}});
  expect(original).toMatchObject({kind:"get",descriptor:{ref:candidate,status:{effective_ref:candidate}},skill_trials:[]});
  if(original.kind!=="get")throw Error("Expected saved Skill detail");
  const admitted=await new FileSkillEvaluationTrialStore(root).admit(trial);
  const value=await executeSettingsResource({host,memory,context,action:{kind:"get",identity:{kind:"skill",id:candidate.id,scope:candidate.scope}},check:async()=>{}});
  expect(value).toMatchObject({kind:"get",descriptor:original.descriptor,skill_trials:[{trial_id:trial.trial_id,candidate_ref:candidate,state:"awaiting_evidence",issues:["skill_trial_status_original_task_missing"],evidence:[]}]});
  const source=await executeSettingsResource({host,memory,context,action:{kind:"read",page:{ref:candidate,offset:0,limit:65536}},check:async()=>{}});
  expect(source.kind).toBe("read");expect(await new FileSkillEvaluationTrialStore(root).read(trial.trial_id)).toEqual(admitted);
  await expect(executeSettingsResource({host,memory,context:{...context,task_scope:{kind:"project",project_id:"project_b"},allow_global:false},action:{kind:"get",identity:{kind:"skill",id:candidate.id,scope:candidate.scope}},check:async()=>{}})).rejects.toMatchObject({failure:{code:"scope_denied"}});
 }finally{await retainRoot(root);}
},60000);

it("preserves bounded original protected proof diagnostics independently of the current descriptor",async()=>{
 const {originalProtectedTrialIssues}=await import("../../src/utility/resources/skill-trial-status.js");
 const trialId="trial_"+"a".repeat(32);
 expect(originalProtectedTrialIssues({schema_version:1,trial_id:trialId,state:"failed",issues:["Original protected criterion failed"],proof_digest:null},trialId)).toEqual(["Original protected criterion failed"]);
 expect(originalProtectedTrialIssues({schema_version:1,trial_id:trialId,state:"pending",issues:Array(32).fill("x".repeat(600)),proof_digest:null},trialId)).toEqual(Array(16).fill("x".repeat(512)));
 expect(originalProtectedTrialIssues({schema_version:1,trial_id:trialId,state:"failed",issues:["Other trial"],proof_digest:null},"trial_"+"b".repeat(32))).toEqual(["skill_trial_original_validation_unavailable"]);
});
it("accepts exact protected preparation as an authenticated retained settings effect, without source mutation or grants", () => {
 const ref={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)};
 expect(contracts.settingsResourceRequestSchema.safeParse({target:{kind:"workspace"},action:{kind:"prepare_system",ref}}).success).toBe(true);
 expect(contracts.isSettingsResourceMutation({kind:"prepare_system",ref} as never)).toBe(true);
 expect(contracts.settingsResourceRequestSchema.safeParse({target:{kind:"workspace"},action:{kind:"prepare_system",ref,actor:"system"}}).success).toBe(false);
});

it("upgrades a custom preserved Style through the existing settings owner without changing its default or running a preview",async()=>{
 const {mkdtemp}=await import("node:fs/promises"),{join,resolve}=await import("node:path");
 const {createDesktopCreationResourceSources}=await import("../../src/utility/resources/sources.js"),{executeSettingsResource}=await import("../../src/utility/resources/settings-service.js");
 const {StyleResourceOwner}=await import("@onepix/library-management"),{unwrapResource}=await import("@onepix/application"),{source}=await import("../../../../packages/resources/test/style-profile-fixture.js");
 const root=await mkdtemp(join(activeRoot,"style-upgrade-"));await retainRoot(root);
 const host=await createDesktopCreationResourceSources({now:()=>"2026-10-21T00:00:00Z",signal:new AbortController().signal,root,resourcesRoot:resolve("resources"),policyKeys:{knowledge:"a".repeat(64),style:"b".repeat(64),skill:"c".repeat(64)}});
 const context={actor:"user" as const,task_scope:{kind:"global" as const},allow_global:true,operation_id:"resource_operation_settings_upgrade_seed",timestamp:"2026-10-16T00:00:00Z"};
 let previews=0;
 const style=new StyleResourceOwner({...host.ownerDependencies.style,files:host.files,bytesDigest:host.bytesDigest,validation:{validate:async()=>({state:"passed",issues:[]})},projections:{reconcile:async()=>{previews++;throw Error("Upgrade source validation cannot spend preview budget");}}});
 const identity={kind:"style" as const,id:"custom.preserved",scope:context.task_scope};
 const saved=unwrapResource(await style.mutate(context,{schema_version:1,action:"create",identity,fields:{name:"Preserved",summary:"",applicability:{stages:[],tags:[],languages:[],condition:""}},body:source().body,reason:"Preserve source"}));
 const ref=saved.receipt.resource_ref!,slot={kind:"style" as const,scope:context.task_scope,purpose:"creation"},before=await host.catalog.getDefault(context,slot);
 const result=await executeSettingsResource({host,memory:{} as import("@onepix/library-management").MemoryResourceOwner,owners:{style,skill:{} as import("@onepix/library-management").SkillResourceOwner},context:{...context,operation_id:"resource_operation_settings_upgrade"},action:{kind:"upgrade_style",ref:{...ref,kind:"style"}},check:async()=>{}});
 expect(result.kind).toBe("mutation");expect(unwrapResource(await style.get(context,identity))?.content.body).toMatchObject({schema_version:2,style_type:"preset"});
 expect(await host.catalog.getDefault(context,slot)).toEqual(before);expect(previews).toBe(0);expect(unwrapResource(await style.readRevision(context,ref))?.body).toEqual(source().body);
});
