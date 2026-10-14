import {expect,test} from "vitest";
import {join} from "node:path";
import {writeFile} from "node:fs/promises";
import {FileDocumentStore,FilePlanningAttachmentStore} from "@onepix/persistence";
import {agentIpcChannels,agentSessionViewSchema,agentPlanRequestIpcSchema} from "@onepix/contracts";
import {AgentDocumentGrantReader,AgentDocumentImportService} from "../../src/main/agent-document-import-service.js";
import {AgentIpcHandlers,type AgentIpcClient} from "../../src/main/agent-ipc-handlers.js";
import type {ResolvedFrame} from "../../src/main/sender-policy.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../../tests/support/configuration-cleanup-native-evidence.js";

test("actual trusted Main import and plan route persists exact selection before Utility forwarding and keeps owner token out",async()=>{
 const h=await installCleanupNativeEvidence("main-planning-ipc", { evidence_root: ".superpowers/sdd/2026-09-07-creation-resource-integration/configuration-cleanup/fix1/failed-fixtures" });let handlers:AgentIpcHandlers|undefined;
 await runCleanupOwnerOperation(h, async () => {
 try{
  const root=join(h.path,"store"),path=join(h.path,"source.md");await writeFile(path,"Genuine Main attachment source.");
  const attachments=new FilePlanningAttachmentStore(root),documents=new FileDocumentStore(root),workspace={display_title:"Plan",output_policy:"global" as const};
  let scopeDigest = "b".repeat(64);
  let changeDuringForward = false;
  const serviceDependencies={attachments,documents,nextOwner:()=>({owner_id:"host_generated",owner_token:"a".repeat(64)}),nextDocumentId:()=>"main-ipc-source",now:()=>"2026-09-30T00:00:00Z",resolveWorkspace:async()=>({scope:{kind:"global" as const},workspace_digest:scopeDigest}),reader:new AgentDocumentGrantReader({dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[path]})},nextGrantId:()=>`agent_grant_${"a".repeat(32)}`,now:()=>Date.now()})};
  const service=new AgentDocumentImportService(serviceDependencies);
  const session=agentSessionViewSchema.parse({schema_version:1,agent_session_id:`agt_${"a".repeat(32)}`,owner_token:`agt_owner_${"b".repeat(64)}`,revision:0,status:"idle",created_at:"2026-09-30T00:00:00Z",updated_at:"2026-09-30T00:00:00Z"});
  let forwarded:unknown;
  const unexpected=async()=>{throw Error("Unexpected Agent operation");};
  const client:AgentIpcClient={plan:async request=>{forwarded=request;const selection=(request as unknown as {host_selection:any}).host_selection;expect(await attachments.getSelection(selection.owner_id,selection.plan_operation_id )).toEqual(selection);if(changeDuringForward)scopeDigest="c".repeat(64);return session;},activityForTask:unexpected,approveAndStart:unexpected,cancel:unexpected,current:async()=>({availability:{available:false as const,reason:"agent_disabled" as const},session}),reject:unexpected,removeDocument:unexpected,onGenerationDisposed:()=>()=>{},subscribe:()=>()=>{}};
  const frame:ResolvedFrame={detached:false,frameToken:"original",origin:"onepix://app",parent:null,processId:1,routingId:2,url:"onepix://app/index.html",isDestroyed:()=>false,get top(){return frame;}};
  handlers=new AgentIpcHandlers({appOrigin:"onepix://app",client,documentImport:service,frameResolver:{resolveCurrent:candidate=>candidate===frame?frame:undefined},senderLifecycle:{isDestroyed:()=>false,onDestroyed:()=>()=>{},onNavigated:()=>()=>{}}});handlers.activate();
  const event={sender:{send:()=>{}},senderFrame:frame};
  await writeFile(path, Buffer.from([0xc3,0x28]));
  const invalidRequest = { workspace, operation_id: "refused_original" };
  const refused = await handlers.routes.get(agentIpcChannels.documentImport)!(event, invalidRequest);
  expect(refused).toEqual({ ok:false, error:{ code:"document_invalid", retryable:false } });
  expect(await handlers.routes.get(agentIpcChannels.documentImport)!(event, invalidRequest)).toEqual(refused);
  const refusedStatus = await handlers.routes.get(agentIpcChannels.sessionCurrent)!(event, { planning:{workspace} }) as any;
  expect(refusedStatus.ok).toBe(true);
  expect(refusedStatus.value.planning_recovery.imports).toContainEqual({ operation_id:"refused_original",
    status:"failed", kind:"file_picker", failure:{schema_version:1,code:"malformed_utf8"} });
  await writeFile(path, "Genuine Main attachment source.");
  const imported=await handlers.routes.get(agentIpcChannels.documentImport)!(event,{workspace,operation_id:"import_original"}) as {ok:boolean;value:any};
  expect(imported.ok).toBe(true);expect(imported.value.attachment.operation_id).toBe("import_original");
  const plan=agentPlanRequestIpcSchema.parse({workspace,planning:{owner:imported.value.attachment.owner,plan_operation_id:"plan_original",receipts:[{operation_id:"import_original",receipt_digest:imported.value.attachment.receipt_digest}]},request:{schema_version:1,goal:"Use selected original sources",budget:{max_approval_points:0,max_cost_microunits:0,max_time_ms:1000,max_tool_calls:1},capability_requirements:[],constraints:{},context_scopes:[{kind:"user",id:"global"}],desired_artifact_kinds:["video"],prompt_version:"1.0.0",skill_set_version:"1.0.0"}});
  const result=await handlers.routes.get(agentIpcChannels.plan)!(event,plan) as {ok:boolean};expect(result.ok).toBe(true);
  expect(JSON.stringify(forwarded)).not.toContain(imported.value.attachment.owner.owner_token);
  expect(forwarded).toMatchObject({request:plan.request,workspace,host_selection:{plan_operation_id:"plan_original",receipts:plan.planning!.receipts}});
  changeDuringForward = true;
  const changedWhileForwarding = await handlers.routes.get(agentIpcChannels.plan)!(event, plan) as { ok: boolean };
  expect(changedWhileForwarding.ok).toBe(false);
  changeDuringForward = false;
  scopeDigest = "b".repeat(64);
  await attachments.reserveImport(imported.value.attachment.owner,"original_unknown");
  handlers.dispose();
  const restarted=new AgentDocumentImportService({...serviceDependencies,attachments:new FilePlanningAttachmentStore(root),nextOwner:()=>{throw Error("must not mint after renderer refs are lost");}});
  handlers=new AgentIpcHandlers({appOrigin:"onepix://app",client,documentImport:restarted,frameResolver:{resolveCurrent:candidate=>candidate===frame?frame:undefined},senderLifecycle:{isDestroyed:()=>false,onDestroyed:()=>()=>{},onNavigated:()=>()=>{}}});handlers.activate();
  const recovered=await handlers.routes.get(agentIpcChannels.sessionCurrent)!(event,{planning:{workspace}}) as {ok:boolean;value:any};
  expect(recovered.ok).toBe(true);
  expect(recovered.value.planning_recovery.owner).toEqual(imported.value.attachment.owner);
  expect(recovered.value.planning_recovery.imports).toContainEqual({operation_id:"original_unknown",status:"pending",kind:"file_picker"});
  expect(recovered.value.planning_recovery.imports).toContainEqual({operation_id:"import_original",status:"committed",kind:"file_picker",receipt_digest:imported.value.attachment.receipt_digest,document:imported.value});
  expect(recovered.value.planning_recovery.plans).toEqual([{plan_operation_id:"plan_original",status:"admitted",selection:(forwarded as {host_selection:unknown}).host_selection}]);
  expect(recovered.value.session).toBeNull();
  expect(recovered.value.planning_states).toEqual([{owner_id:imported.value.attachment.owner.owner_id,plan_operation_id:"plan_original",status:"unknown"}]);
  const unknownImport=await handlers.routes.get(agentIpcChannels.documentImport)!(event,{workspace,operation_id:"original_unknown"}) as {ok:boolean;error:any};
  expect(unknownImport).toEqual({ok:false,error:{code:"operation_unknown",retryable:false}});
  const picker = serviceDependencies.reader.select;
  let selections = 0;
  serviceDependencies.reader.select = async (...args) => {
    selections += 1;
    return picker.apply(serviceDependencies.reader, args);
  };
  const lostRefImport = await handlers.routes.get(agentIpcChannels.documentImport)!(event, {
    workspace, operation_id: "accidental_fresh_after_lost_refs",
  });
  expect(lostRefImport).toEqual({ok:false,error:{code:"operation_unknown",retryable:false}});
  expect(selections).toBe(0);
  expect(await attachments.lookupImport(imported.value.attachment.owner,"accidental_fresh_after_lost_refs")).toBeUndefined();
 }finally{handlers?.dispose();}
 }, { deadline_ms: 180000, shutdown: () => handlers?.dispose() });
});
