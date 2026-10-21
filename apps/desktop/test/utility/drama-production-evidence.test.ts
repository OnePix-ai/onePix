import {expect,it} from "vitest";
import {NativeDramaEvidenceReaders} from "../../../../packages/node-engine/src/internal/utility/short-drama/evidence-readers.js";
import {dramaProductionHostFixture} from "./drama-production-host-fixture.js";
it("never treats a running, unknown or failed original producer as reusable completed media",async()=>{
 const f=await dramaProductionHostFixture(),admission=f.f.f.admission;let status="running",operation="running",reads=0;const reader=new NativeDramaEvidenceReaders({...f.options,entry:()=>({originalAdmission:async()=>admission,sessions:{get:async()=>({operations:[{id:admission.operation_id,status:operation}]})}}),composition:()=>({sourceAuthority:{resolveProducerOwner:async()=>({parent:admission,run:{status}})}}),artifacts:{list:async()=>{reads++;throw Error("No reusable native media read before terminal authority");}}} as never);
 for(const [runStatus,operationStatus] of [["running","running"],["completed","unknown"],["completed","failed"],["failed","succeeded"]] as const){status=runStatus;operation=operationStatus;await expect(reader.readProduction(admission.task_id,new AbortController().signal)).rejects.toThrow("drama_reuse_original_not_completed");}expect(reads).toBe(0);
});
