import { requireVideoCreationDocument } from "@onepix/domain";
import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {mkdir,writeFile} from "node:fs/promises";
import {creationResourceSourcePageSchema} from "@onepix/domain";
import {originalCreationRecords} from "./support/product-entry-records.js";
import {listenProductEntryModel} from "./fixtures/product-entry-model.js";
import {automaticKinds,automaticMarker,saveAutomaticSource,publishedSetupReceipt} from "./support/whole-upgrade-resource-setup.js";
import {launchWholeUpgradeEntry} from "./support/whole-upgrade-entry.js";

test("four distinct fresh current tasks automatically receive each exact full default source",async({},info)=>{
 test.setTimeout(570000);const owned=info.outputPath(`fresh-resources-${randomUUID()}`);await mkdir(owned,{recursive:true});
 const model=await listenProductEntryModel(join(owned,"model.jsonl"),{resourceKinds:[]});let entry:Awaited<ReturnType<typeof launchWholeUpgradeEntry>>|undefined;
 try{
  entry=await launchWholeUpgradeEntry(owned,model.origin);const {page,detail}=entry;
  const proofs=[];
  for(const kind of automaticKinds){
   const action=saveAutomaticSource(kind);
   const save=await page.evaluate(raw=>window.onePix.taskResources.settings({target:{kind:"workspace"},action:JSON.parse(raw)}),JSON.stringify(action));
   expect(save.kind).toBe("settings");if(save.kind!=="settings"||save.value.kind!=="mutation")throw Error("Original owner save receipt unavailable");
   let current=publishedSetupReceipt(save.value.outcome,kind);const receipts=[current.receipt];
   const publicationActions:("validate"|"rebuild_projection")[]=kind==="style"?["validate","rebuild_projection"]:["validate"];
   for(const action of publicationActions){
    const result=await page.evaluate(({kind,action,id,revision,state})=>window.onePix.taskResources.settings({target:{kind:"workspace"},action:{kind:"lifecycle",resource_kind:kind,id,action,expected_revision:revision,expected_state_revision:state}}),{kind,action,id:current.ref.id,revision:current.ref.revision,state:current.state_revision});
    expect(result.kind).toBe("settings");if(result.kind!=="settings"||result.value.kind!=="mutation")throw Error("Original publication receipt unavailable");current=publishedSetupReceipt(result.value.outcome,kind);receipts.push(current.receipt);
   }
   const ref=current.ref;
   if(kind==="skill"){
    const ready=await page.evaluate(ref=>window.onePix.taskResources.resolve({target:{kind:"workspace"},ref}),ref);
    expect(ready).toMatchObject({kind:"resolve",descriptor:{ref,status:{effective_ref:ref,validation:{state:"passed"}}}});
   }
   const get=await page.evaluate(kind=>window.onePix.taskResources.settings({target:{kind:"workspace"},action:{kind:"get_default",resource_kind:kind}}),kind);
   if(get.kind!=="settings"||get.value.kind!=="get_default")throw Error("Current default observation unavailable");
   const set=await page.evaluate(({kind,ref,expected})=>window.onePix.taskResources.settings({target:{kind:"workspace"},action:{kind:"set_default",resource_kind:kind,expected_revision:expected,target:ref}}),{kind,ref,expected:get.value.binding?.revision??null});
   if(set.kind!=="settings"||set.value.kind!=="mutation")throw Error("Original default receipt unavailable");expect(set.value.outcome.settlement).not.toBe("pending");
   const defaultAfter=await page.evaluate(kind=>window.onePix.taskResources.settings({target:{kind:"workspace"},action:{kind:"get_default",resource_kind:kind}}),kind);if(defaultAfter.kind!=="settings"||defaultAfter.value.kind!=="get_default")throw Error("Original default publication unavailable");expect(defaultAfter.value.binding?.target).toEqual(ref);
   const resolved=await page.evaluate(ref=>window.onePix.taskResources.resolve({target:{kind:"workspace"},ref}),ref);if(resolved.kind!=="resolve")throw Error("Actual published resource unavailable");expect(resolved.descriptor.ref).toEqual(ref);expect(resolved.descriptor.status.effective_ref).toEqual(ref);
   const read=await page.evaluate(async ({ref,kind})=>window.onePix.taskResources.read({target:{kind:"workspace"},page:{ref,source:kind==="skill"?{kind:"skill_file",path:"SKILL.md"}:{kind:"body"},offset:0,limit:65536}}),{ref,kind});
   expect(read.kind).toBe("read");if(read.kind!=="read")throw Error("Original owner source unavailable");const source=creationResourceSourcePageSchema.parse(read.page);expect(source.completeness).toBe("whole");expect(source.offset).toBe(0);expect(source.next_offset).toBeUndefined();expect(source.text).toContain(automaticMarker(kind));model.automaticPages.set(kind,source);
   proofs.push({kind,ref,source,save,receipts,default_receipt:set.value.outcome,defaultAfter,resolved});
  }
  const ids=[];
  for(const kind of automaticKinds){const id=await entry.create(`Automatically adopt the exact default ${kind} in this fresh task.`);ids.push(id);const source=model.automaticPages.get(kind)!,ref=source.ref,guidance=kind==="skill"?source.text:(JSON.parse(source.text) as Record<string,string>)[kind==="memory"?"content":"description"];
   const prefix=`Automatic ${kind} adoption verified: ${ref.id} revision ${ref.revision}. Current guidance: `,expectedReply=prefix+guidance;
   let current:Awaited<ReturnType<typeof detail>>|undefined;
   await Promise.race([expect.poll(async()=>{
    const snapshot=await detail(id),failure=snapshot.conversation.find(event=>event.payload.type==="assistant.failure");
    if(failure?.payload.type==="assistant.failure")throw Error(`Automatic ${kind} adoption failed: ${failure.payload.code}`);
    const reply=snapshot.conversation.findLast(event=>event.payload.type==="assistant.reply");
    if(reply?.payload.type!=="assistant.reply"||!snapshot.conversation.some(event=>event.sequence>reply.sequence&&event.payload.type==="creation.stage"&&event.payload.status==="yielded"))return undefined;
    if(reply.payload.message===expectedReply)current=snapshot;return reply.payload.message;
   },{timeout:90000}).toBe(expectedReply),model.failure.then(error=>{throw error;})]);
   if(!current)throw Error("Original durable reply and yielded snapshot unavailable");
   const renderedReply=page.locator(".task-session-assistant-reply").filter({hasText:prefix});await expect(renderedReply).toBeVisible();
   if(kind==="skill"){
    const heading=renderedReply.getByRole("heading",{level:2});await expect(heading).toBeVisible();await expect(heading).toHaveText(expectedReply.split("\n---\n")[0]!);
    await expect(renderedReply.getByText(automaticMarker(kind),{exact:true})).toBeVisible();
   }else await expect(renderedReply.getByText(expectedReply,{exact:true})).toBeVisible();
   const actualCall=model.calls.findLast(call=>(call as {envelope?:{trusted_state?:{task_session_id:string}}}).envelope?.trusted_state?.task_session_id===id);expect(actualCall).toBeDefined();expect(current.agent_composition&&"source_selections" in current.agent_composition?current.agent_composition.source_selections:undefined).toMatchObject({knowledge:[],skills:[]});expect(requireVideoCreationDocument(current.creation_document)?.shots).toHaveLength(0);await writeFile(join(owned,`fresh-${kind}.json`),JSON.stringify({detail:current,actual_model_request:actualCall,expected_owner_full_page:model.automaticPages.get(kind)},null,2));
  }
  expect(new Set(ids).size).toBe(4);await writeFile(join(owned,"proof.json"),JSON.stringify({fresh_task_ids:ids,proofs,original_records:await originalCreationRecords(entry.profile),model_calls:model.calls,scope:"Actual owners publish fresh resources; four different new current-form tasks receive exact whole body or full Skill method source and immutable ref automatically. Actual settings owner validation and four fresh Agent/model source adoption, zero paid calls; no resource/task record seeding."},null,2));
 }finally{try{if(entry)await entry.close();}finally{await model.close();}}
});
