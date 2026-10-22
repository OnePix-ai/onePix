import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {afterEach,expect,it,vi} from "vitest";
import {creationJournalEventSchema} from "@onepix/agent-contracts";
import {FileCreationModelPinStore,FileSkillEvaluationTrialStore,FileWorkspaceOperationStore,FileWorkspaceOwnerStore} from "@onepix/persistence";
import {compileSkillBundleV2} from "@onepix/skills";
import {evaluateCreatorEffectSkill,type CreatorEffectSkillEvaluationInput} from "../../src/utility/resources/creator-effect-skill-evaluator.js";

// Self-contained read-only owner/evaluator boundary. No historical root is opened;
// the retained native copy proves the fixture's receipt, not new App/native acceptance.
const fixture=JSON.parse(readFileSync(new URL("../../../../tests/fixtures/creator-copy-trial.json",import.meta.url),"utf8"));
afterEach(()=>vi.restoreAllMocks());
// The captured envelope/command fields match V2; project only their version tags.
// Keep all nested resource commands, receipts, hashes and historical bytes unchanged.
function currentJournalEvent(value: unknown) {
 if(value===null||typeof value!=="object"||Array.isArray(value))throw Error("Captured journal event missing");
 const event=value as Record<string,unknown>;
 if(event.schema_version!==1||event.payload===null||typeof event.payload!=="object"||Array.isArray(event.payload))throw Error("Captured journal V1 shape differs");
 const payload=event.payload as Record<string,unknown>;
 let currentPayload=payload;
 if(payload.type==="model.decision"){
  if(payload.decision===null||typeof payload.decision!=="object"||Array.isArray(payload.decision))throw Error("Captured command decision missing");
  const decision=payload.decision as Record<string,unknown>;
  if(decision.schema_version!==1||decision.type!=="command")throw Error("Captured command decision shape differs");
  currentPayload={...payload,decision:{...decision,schema_version:2}};
 }
 return creationJournalEventSchema.parse({...event,schema_version:2,payload:currentPayload});
}
async function evaluate(readback:"destination"|"source",control?:"short"|"root"|"digest"|"receipt"|"original-binding") {
 const data=structuredClone(fixture),events=data.events.map((event:unknown)=>currentJournalEvent(event));
 const read=events.find((event:typeof events[number])=>event.payload.type==="model.decision"&&event.payload.decision.type==="command"&&event.payload.decision.tool.id==="workspace.read")!;
 if(read.payload.type!=="model.decision"||read.payload.decision.type!=="command")throw Error("Fixture read decision missing");
 const input=read.payload.decision.input as {path:string;length:number;root_id:string};
 input.path=readback==="destination"?data.trial.cases[0].input.destination:"source.txt";
 if(control==="short")input.length=20;
 if(control==="root")input.root_id="foreign_root";
 if(control==="digest"){
  const observation=events.find((event:typeof events[number])=>event.sequence===45)!;
  if(observation.payload.type!=="action.observation")throw Error("Fixture read observation missing");
  (observation.payload.output as {sha256:string}).sha256="0".repeat(64);
 }
 if(control==="receipt")data.receipt.sha256="0".repeat(64);
 if(control==="original-binding")data.copyOperation.root_identity="foreign_root_identity";
 vi.spyOn(FileSkillEvaluationTrialStore.prototype,"read").mockResolvedValue(data.trial);
 vi.spyOn(FileCreationModelPinStore.prototype,"get").mockResolvedValue(data.modelPin);
 vi.spyOn(FileWorkspaceOwnerStore.prototype,"get").mockResolvedValue(data.owner);
 vi.spyOn(FileWorkspaceOperationStore.prototype,"get").mockResolvedValue(data.copyOperation);
 const workspaceLookup=vi.fn(async()=>data.receipt),check=vi.fn(async()=>{});
 const body=data.candidate.content.body;
 const bundle=await compileSkillBundleV2({schema_version:2,manifest:body.manifest,files:[{path:"SKILL.md",encoding:"utf8",media_type:"text/markdown",content:body.markdown}]},{digest:async(bytes)=>createHash("sha256").update(bytes).digest("hex")});
 expect(bundle.bundle_digest).toBe(data.trial.bundle_digest);
 const result=await evaluateCreatorEffectSkill({trial_id:data.trial.trial_id,root:"/read-only-evaluator-port",task_session_id:data.trial.task_session_id,current_availability_digest:data.trial.availability_digest,original_action:currentJournalEvent(data.originalAction),signal:new AbortController().signal,check,workspaceLookup,
  entry:{journal:{visit:async(_id:string,visit:(event:typeof events[number])=>void)=>{for(const event of events)visit(event);}}} as CreatorEffectSkillEvaluationInput["entry"],
  sources:{ownerDependencies:{skill:{admissions:{readOriginal:async()=>({status:"ok",value:data.validation})}}},repositories:{skill:{get:async()=>({status:"ok",value:data.candidate})}}} as unknown as CreatorEffectSkillEvaluationInput["sources"],
  request:{binding:{operation_id:data.validation.operation_id,resource_ref:data.trial.candidate_ref,bundle_digest:bundle.bundle_digest,examples_digest:data.trial.examples_digest},bundle,examples:body.examples}});
 expect(workspaceLookup).toHaveBeenCalledTimes(control==="original-binding"?0:1);
 // Reconciliation performs lookup only; no execute/reconcile/provider/render port exists.
 return result;
}
it("validates the original copy destination readback without repeating its effect",async()=>{
 expect(await evaluate("destination")).toMatchObject({state:"completed",cases:[{id:"note",checks:[{id:"output",passed:true}]}]});
});
it("rejects a source-only read as evidence of the copied destination",async()=>{
 expect(await evaluate("source")).toMatchObject({state:"pending",issues:["skill_trial_readback_missing:note:output"]});
});
it.each(["short","root","digest"] as const)("rejects %s destination readback evidence",async control=>{
 expect(await evaluate("destination",control)).toMatchObject({state:"pending",issues:["skill_trial_readback_missing:note:output"]});
});
it.each(["receipt","original-binding"] as const)("retains the exact %s authentication",async control=>{
 expect(await evaluate("destination",control)).toMatchObject({state:"unavailable",issues:[control==="receipt"?"skill_trial_workspace_receipt_mismatch":"skill_trial_workspace_original_binding_missing"]});
});
