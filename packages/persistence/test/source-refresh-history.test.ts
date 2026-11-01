import {createHash} from "node:crypto";
import {readFile,readdir,writeFile,mkdtemp,rm,link,lstat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {expect,it} from "vitest";
import {creationSourceAdoptionSchema,creationSourceRefreshSchema} from "@onepix/application";
import {FileCreationSourceAdoptionStore} from "../src/creation-source-adoption-store.js";
import {canonicalAgentJson,recordFileName,writeAgentRecord} from "../src/agent-record-file.js";
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from "../../../tests/support/configuration-cleanup-native-evidence.js";
const hash=(v:unknown)=>createHash("sha256").update(canonicalAgentJson(v)).digest("hex");
const sha="a".repeat(64),id=`adoption_${"a".repeat(26)}`,session=`task_session_${"a".repeat(26)}`,at="2026-10-01T00:00:00.000Z";
function receipt(){return creationSourceAdoptionSchema.parse({schema_version:1,id,created_at:at,source:{schema_version:1,task_session_id:session,task_id:"task_source",work_id:"work_source",scope:{kind:"global"},original_owner_digest:sha,action_id:"adopt",action_digest:sha,request_digest:sha,grant_revision:0,import_operation_id:sha,import_action_id:"import",import_command_digest:sha,import_binding_digest:sha,root_id:"root_global",root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000002",root_revision:0,relative_path:"source.png",resource:{schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_source",digest:sha},byte_count:10},artifact:{schema_version:1,id:`art_${"a".repeat(26)}`,task_id:"task_source",kind:"image",digest:sha},record:{schema_version:1,task_id:"task_source",kind:"image",path:"artifacts/source.png",sha256:sha,size:10,created_at:at}});}
function observation(revision:number,action=`refresh_${revision}`){return creationSourceRefreshSchema.parse({schema_version:1,adoption_id:id,revision,receipt_digest:hash(receipt()),task_session_id:session,work_id:"work_source",document_revision:0,action_id:action,action_digest:hash(action),request_digest:hash({revision}),grant_revision:0,checked_at:at,affected_shots:["shot_3"],status:revision>32?"changed":"unchanged",path:"source.png",sha256:sha,transitions:[]});}
it("continues actual source owner publication beyond 32 checks while retaining its immutable receipt",async()=>{
 const evidence=await installCleanupNativeEvidence("refresh-history",{evidence_root:resolve("test-results/native-evidence")});
 await runCleanupOwnerOperation(evidence,async signal=>{
  const store=new FileCreationSourceAdoptionStore(evidence.path),original=receipt();await store.reserve(id,original.source);await store.finish(original,async()=>{});
  // Real old v1 history remains readable; first new publication archives it non-destructively.
  await writeAgentRecord(evidence.path,"creation-source-adoptions-v1",id,{schema_version:1,id,source:original.source,receipt:original,refresh_history:[observation(1),observation(2)]});
  expect(await store.getRefresh(id,1,signal)).toEqual(observation(1));
  for(let revision=3;revision<=34;revision++)await store.refresh(observation(revision),revision-1,async()=>{});
  const saved=(await store.get(id))!;expect(saved.receipt).toEqual(original);expect(saved.refresh_history).toHaveLength(32);expect(saved.refresh_history?.at(-1)).toMatchObject({revision:34,status:"changed"});
  expect(await store.getRefresh(id,1,signal)).toEqual(observation(1));
  expect(await store.getRefresh(id,34,signal)).toEqual(observation(34));
  await expect(store.refresh(observation(35),33,async()=>{})).rejects.toThrow("revision_conflict");
  await expect(store.refresh({...observation(35),receipt_digest:"b".repeat(64)},34,async()=>{})).rejects.toThrow("receipt_mismatch");
  await expect(store.refresh({...observation(35),work_id:"other"},34,async()=>{})).rejects.toThrow("revision_conflict");
  const directory=join(evidence.path,"creation-source-adoptions-v1"),before=await readdir(directory);let admits=0;
  await expect(store.refresh(observation(35,"refused_action"),34,async()=>{if(++admits===2)throw Error("publication_revoked");},signal)).rejects.toThrow("publication_revoked");
  expect((await readdir(directory)).length).toBeGreaterThan(before.length); // retained orphan, no committed pointer
  expect((await store.get(id))!.refresh_head?.revision).toBe(34);
  expect(await store.getRefresh(id,35,signal)).toBeUndefined();
  const results=await Promise.allSettled([store.refresh(observation(35,"winner_a"),34,async()=>{},signal),store.refresh(observation(35,"winner_b"),34,async()=>{},signal)]);
  expect(results.filter(v=>v.status==="fulfilled")).toHaveLength(1);expect(results.filter(v=>v.status==="rejected")).toHaveLength(1);
  const beforeRace=(await store.get(id))!,race=observation(36,"insertion_race"),evidenceId=`refresh_${hash({adoption_id:id,revision:36,action_id:race.action_id,action_digest:race.action_digest})}`;
  const inserted={schema_version:1,id:evidenceId,observation:{...race,status:"missing"},previous:beforeRace.refresh_head};let injected=false;
  await expect(store.refresh(race,35,async()=>{if(!injected){injected=true;await writeAgentRecord(evidence.path,"creation-source-adoptions-v1",evidenceId,inserted);}},signal)).rejects.toThrow();
  expect((await store.get(id))!.refresh_head).toEqual(beforeRace.refresh_head);
  expect(await readFile(join(directory,recordFileName(evidenceId)),"utf8")).toContain('"status":"missing"');
  const closed=new AbortController();closed.abort(Error("closed_read"));await expect(store.getRefresh(id,1,closed.signal)).rejects.toThrow("closed_read");
  await expect(store.getRefresh(id,1,AbortSignal.timeout(1))).rejects.toThrow();
  const current=(await store.get(id))!,head=current.refresh_head!,file=join(directory,recordFileName(head.evidence_id));
  const raw=await readFile(file,"utf8");const tampered=raw.replace('"status":"changed"','"status":"missing"');expect(tampered).not.toBe(raw);await writeFile(file,tampered);
  await expect(store.getRefresh(id,1,signal)).rejects.toThrow();
  await evidence.record({event:"refresh_chain_controls",old_revision:1,current_revision:35,unreachable_orphan_retained:true,timeout_ms:1,lookup_writes:0});
 },{deadline_ms:120000});
},130000);

it("keeps refresh lookup pure while an authorized publication can finish its stranded original evidence link",async()=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-refresh-publication-"));
 try{
  const store=new FileCreationSourceAdoptionStore(root),original=receipt();await store.reserve(id,original.source);await store.finish(original,async()=>{});
  const next=observation(1),evidenceId=`refresh_${hash({adoption_id:id,revision:1,action_id:next.action_id,action_digest:next.action_digest})}`,evidence={schema_version:1,id:evidenceId,observation:next,previous:null};
  await writeAgentRecord(root,"creation-source-adoptions-v1",evidenceId,evidence,undefined,{createOnly:true});
  const directory=join(root,"creation-source-adoptions-v1"),file=join(directory,recordFileName(evidenceId)),temporary=join(directory,`.${recordFileName(evidenceId)}.create-00.tmp`);await link(file,temporary);
  expect(await store.getRefresh(id,1,new AbortController().signal)).toBeUndefined();expect((await lstat(file)).nlink).toBe(2);
  await expect(store.refresh(next,0,async()=>{throw Error("publication_revoked");})).rejects.toThrow("publication_revoked");expect((await lstat(file)).nlink).toBe(2);
  await store.refresh(next,0,async()=>{});expect(await store.getRefresh(id,1,new AbortController().signal)).toEqual(next);expect((await lstat(file)).nlink).toBe(1);
 }finally{await rm(root,{recursive:true,force:true});}
});
