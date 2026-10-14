import { loadCurrentScriptToVideoSkill } from "../../../tests/support/current-planning-skill.js";
import {createHash,randomUUID} from "node:crypto";
import {appendFile,cp,mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {withAgentRecordLease} from "../src/agent-record-file.js";
import {FileCreationJournalStore} from "../src/creation-journal-store.js";
import {configureAgentRecordLeasePort} from "../src/agent-record-lease.js";
import {NativeAgentRecordLeasePort} from "../../../apps/desktop/src/native-fs-guard/record-client.js";
import {testRecordLeasePort,testRecordLeaseResolver} from "../../../tests/support/configure-record-lease.js";
import {NativeEvidenceJournal,runCleanupOwnerOperation} from "../../../tests/support/configuration-cleanup-native-evidence.js";
const packet=resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/fix1");
const lifetimeMode=process.env.ONEPIX_NATIVE_LIFETIME_SMOKE==="1";
const runnerMode=process.env.ONEPIX_JOURNAL_RUNNER_SMOKE==="1";
const sources=["local-source-native-transitions-34780-1790844225966","local-source-native-transitions-35314-1790844317625"];
it.skipIf(process.env.ONEPIX_RETAINED_JOURNAL_DIAGNOSTIC!=="1").each(sources)("diagnoses bounded original journal reads from labelled copied input %s",async source=>{
 const root=join(packet,"fixtures",`journal-diagnostic-${process.pid}-${Date.now()}`);await mkdir(root,{recursive:true});
 const from=join(packet,"fixtures",source,"creation-journals-v1"),to=join(root,"creation-journals-v1");await cp(from,to,{recursive:true});
 const manifest=[];for(const name of await readdir(from)){const bytes=await readFile(join(from,name));expect(await readFile(join(to,name))).toEqual(bytes);manifest.push({name,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});}
 await writeFile(join(root,"copied-journal-input.json"),JSON.stringify({source:from,purpose:"isolated journal diagnostic; reads plus labelled response append only on copied020; no original owner replay",total_bytes:manifest.reduce((sum,item)=>sum+item.bytes,0),manifest_sha256:createHash("sha256").update(JSON.stringify(manifest)).digest("hex"),manifest},null,2));
 if(runnerMode){
  const copyManifest:Array<{path:string;bytes:number;sha256:string}>=[];
  const compare=async(a:string,z:string,prefix:string):Promise<void>=>{for(const entry of await readdir(a,{withFileTypes:true})){if(entry.isSymbolicLink())throw Error("diagnostic_symlink_refused");if(entry.isDirectory())await compare(join(a,entry.name),join(z,entry.name),`${prefix}/${entry.name}`);else{const bytes=await readFile(join(a,entry.name));expect(await readFile(join(z,entry.name))).toEqual(bytes);copyManifest.push({path:`${prefix}/${entry.name}`,bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")});}}};
  for(const namespace of ["creation-sessions-v1","creation-documents-v1","creation-initializations-v1","creation-model-pins-v1","workspace-owners-v1","creation-source-adoptions-v1","task-sessions","tasks"]){const original=join(packet,"fixtures",source,namespace),copied=join(root,namespace);await cp(original,copied,{recursive:true});await compare(original,copied,namespace);}
  await writeFile(join(root,"copied-runner-input.json"),JSON.stringify({source,purpose:"isolated context diagnostic; original owner untouched and effects refused",total_bytes:copyManifest.reduce((sum,item)=>sum+item.bytes,0),manifest_sha256:createHash("sha256").update(JSON.stringify(copyManifest)).digest("hex"),manifest:copyManifest},null,2));
 }
 let tracing=Promise.resolve();const trace=(value:Record<string,unknown>)=>{tracing=tracing.then(()=>appendFile(join(root,"protocol-boundaries.jsonl"),JSON.stringify({...value,at:new Date().toISOString()})+"\n"));return tracing;};
 const journal=new NativeEvidenceJournal(root),record=journal.record.bind(journal);journal.record=async value=>{await trace({event:"evidence_record_begin",kind:value.event});await record(value);await trace({event:"evidence_record_end",kind:value.event});};
 let index=0;const port=new NativeAgentRecordLeasePort({resolveForClient:testRecordLeaseResolver.resolveForClient.bind(testRecordLeaseResolver),launchForClient:async(...args)=>{
  const child=await testRecordLeaseResolver.launchForClient(...args),id=index++;await trace({event:"original_launch",id,argv:args[2].argv});
  const originalWrite=child.input.write.bind(child.input);child.input.write=((...values:Parameters<typeof child.input.write>)=>{const bytes=values[0];void trace({event:"original_input",id,bytes:Buffer.byteLength(bytes),type:JSON.parse(String(bytes)).type});return originalWrite(...values);}) as typeof child.input.write;
  child.output.on("data",(bytes:Buffer)=>{void trace({event:"original_output",id,bytes:bytes.length,text:bytes.toString("utf8")});});
  const waiting=child.waitForExit();void waiting.then(result=>trace({event:"original_exit",id,result}));
  await journal.track({argv:args[2].argv,cwd:process.cwd()},child);await trace({event:"original_track_ready",id});return child;
 }});
 configureAgentRecordLeasePort({acquire:async request=>{await trace({event:"acquire_begin",namespace:request.namespace});const guard=await port.acquire(request);await trace({event:"acquire_end",namespace:request.namespace});return {write:async(...args)=>{await trace({event:"write_begin",name:args[0].name,bytes:args[0].bytes.length,createOnly:args[0].createOnly});const result=await guard.write(...args);await trace({event:"write_end"});return result;},delete:guard.delete.bind(guard),quarantine:guard.quarantine.bind(guard),close:async()=>{await trace({event:"close_begin"});await guard.close();await trace({event:"close_end"});}};}});
 const evidence={record:journal.record.bind(journal),cancelOwned:journal.cancelOwned.bind(journal),drain:async()=>{await journal.drain();await tracing;configureAgentRecordLeasePort(testRecordLeasePort);}};
 await runCleanupOwnerOperation(evidence,async signal=>{
  const store=new FileCreationJournalStore(root),id=`task_session_${"a".repeat(26)}`;
  if(lifetimeMode){
   const started=Date.now();await trace({event:"lifetime_control_begin",target:2304,classification:"instance-count only; no elapsed20-minute claim"});
   for(let ordinal=0;ordinal<2304;ordinal++){signal.throwIfAborted();await withAgentRecordLease(root,"creation-journals-v1","diagnostic_lifetime",async()=>{signal.throwIfAborted();});await trace({event:"lifetime_completed",ordinal});}
   expect(index).toBe(2304);await trace({event:"lifetime_control_end",completed:2304,elapsed_ms:Date.now()-started});signal.throwIfAborted();
   await trace({event:"post_lifetime_head_begin"});const current=await store.readHead(id);await trace({event:"post_lifetime_head_end",revision:current?.revision});expect(current?.revision).toBe(206);return;
  }
  signal.throwIfAborted();await trace({event:"read_head_begin"});const head=await store.readHead(id);await trace({event:"read_head_end",revision:head?.revision});expect(head).toBeDefined();
  let decision:import("@onepix/agent-contracts").CreationJournalEventV1|undefined;let count=0;signal.throwIfAborted();await trace({event:"visit_begin"});await store.visit(id,event=>{count++;if(event.event_id===head!.continuation?.active_decision?.event_id)decision=event;});await trace({event:"visit_end",count});expect(count).toBe(head!.event_count);
  signal.throwIfAborted();await trace({event:"page_begin"});const page=await store.page(id,{after_sequence:head!.event_count-2,limit:1});await trace({event:"page_end",count:page.items.length});expect(page.items).toHaveLength(1);
  if(runnerMode){
   const [{DesktopCreationEntry},{DesktopCreationRunnerFactory},{creationModelFixture},{createCreatorSourceCommands},persistence,execution,{}]=await Promise.all([import("../../../apps/desktop/src/utility/task-session/creation-entry.js"),import("../../../apps/desktop/src/utility/task-session/creation-runner-factory.js"),import("../../../apps/desktop/test/utility/creation-model-fixture.js"),import("../../../apps/desktop/src/utility/task-session/creation-source-adoption.js"),import("@onepix/persistence"),import("@onepix/agent-execution"),import("@onepix/skills")]);
   let attemptedEffects=0;const forbidden=():never=>{attemptedEffects++;throw Error("diagnostic_effect_refused");};const clock={now:()=>new Date("2026-10-01T00:00:00.000Z")},tasksRoot=join(root,"tasks");
   const metadata=new persistence.FileTaskSessionStore(root),tasks=new persistence.FsTaskStore(tasksRoot),workspaces=new persistence.FsTaskWorkspaceStore(tasksRoot),artifacts=new persistence.FsArtifactStore(tasksRoot,clock),resources=new persistence.TaskResourceStore(tasksRoot);
   const readArtifact=artifacts.get.bind(artifacts);artifacts.get=async(...args)=>{await trace({event:"artifact_read_begin",args});const bytes=await readArtifact(...args);await trace({event:"artifact_read_end",bytes:bytes?.length,sha256:bytes?createHash("sha256").update(bytes).digest("hex"):null});return bytes;};
   const entry=new DesktopCreationEntry({root,sourceTasksRoot:tasksRoot,clock,metadata,tasks,workspaces,artifacts,kernel:{cancel:forbidden,startWithAcceptance:forbidden},snapshots:{retainForTasks:forbidden}});
   const originalGet=entry.sessions.get.bind(entry.sessions);entry.sessions.get=async(...args)=>{await trace({event:"session_get_begin"});const state=await originalGet(...args);await trace({event:"session_get_end",revision:state?.revision});return state;};
   const originalHead=entry.journal.readHead.bind(entry.journal);entry.journal.readHead=async(...args)=>{await trace({event:"runner_journal_head_begin"});const h=await originalHead(...args);await trace({event:"runner_journal_head_end",revision:h?.revision});return h;};
   const originalVisit=entry.journal.visit.bind(entry.journal);entry.journal.visit=async(...args)=>{await trace({event:"runner_journal_visit_begin"});await originalVisit(...args);await trace({event:"runner_journal_visit_end"});};
   const originalAppend=entry.journal.append.bind(entry.journal);entry.journal.append=async(...args)=>{await trace({event:"runner_journal_append_begin",kind:args[0].payload.type});const result=await originalAppend(...args);await trace({event:"runner_journal_append_end",revision:result.head.revision});return result;};
   let modelCalls=0;const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:(turn)=>{void trace({event:"actual_context_measurement",source_links:turn.source_links,observations:turn.observations.length});return true;},decide:async turn=>{modelCalls++;await trace({event:"actual_model_turn",source_links:turn.source_links,observations:turn.observations.length});expect(turn.source_links?.items).toMatchObject([{refresh_revision:33,snapshot_status:"retained",affected_shots:["shot_selected"]}]);return {schema_version:1,type:"reply",assistant_message:"Diagnostic read-only context reached",rolling_summary:"No effects permitted"};}},()=>{void trace({event:"model_release"});});
   const skill=await loadCurrentScriptToVideoSkill();
   const factory=new DesktopCreationRunnerFactory({entry,runtime:model.runtime,skills:{resolve:()=>skill},verifyArtifact:forbidden,catalogChanges:async(scope,after)=>{await trace({event:"actual_catalog_context",scope,after});return {schema_version:1,scope,system_inventory_digest:"a".repeat(64),after_revision:after,through_revision:after,catalog_revision:after,items:[]};},commands:async(_state,binding)=>[...execution.createHostWorkspaceCommandDefinitions({execute:forbidden,lookup:forbidden}),...createCreatorSourceCommands({entry,taskSessionId:id,binding,resources,artifacts,sourceRefresh:forbidden,sourceAdmission:forbidden})].map(command=>({...command,execute:forbidden,lookup:forbidden}))});
   const cursor=head!.continuation!;expect(cursor.active_decision?.action_status).toBe("completed");const request={continuation_id:cursor.continuation_id,model_call_limit:cursor.model_call_limit,tool_call_limit:cursor.tool_call_limit};
   await trace({event:"factory_open_begin",request});const opened=await factory.open((await entry.sessions.get(id))!,signal,request);await trace({event:"factory_open_end"});
   try{const result=await opened.runner.run({task_session_id:id,...request,signal});await trace({event:"runner_end",result});expect(result).toEqual({status:"yielded",reason:"reply"});expect(modelCalls).toBe(1);expect(attemptedEffects).toBe(0);}finally{opened.release();await trace({event:"factory_release_end"});}
   return;
  }
  if(source.includes("35314")){
   expect(decision?.payload.type).toBe("model.decision");if(decision?.payload.type!=="model.decision")throw Error("diagnostic_decision_missing");
   const response={schema_version:1 as const,task_session_id:id,event_id:randomUUID(),sequence:head!.event_count,timestamp:new Date().toISOString(),document_revision:decision.document_revision,stage:decision.stage,payload:{type:"assistant.response" as const,continuation_id:head!.continuation!.continuation_id,decision_event_id:decision.event_id,text:decision.payload.decision.assistant_message,verified_previews:[]}};
   signal.throwIfAborted();await trace({event:"diagnostic_response_append_begin",bytes:Buffer.byteLength(JSON.stringify(response)),classification:"new isolated test record, not original action replay"});const result=await store.append(response,head!.revision);await trace({event:"diagnostic_response_append_end",appended:result.appended,revision:result.head.revision});expect(result.appended).toBe(true);expect((await store.readHead(id))!.revision).toBe(head!.revision+1);
  }

 },{deadline_ms:lifetimeMode?360000:60000});
},lifetimeMode?390000:90000);
