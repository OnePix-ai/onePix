import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it,expect,vi} from "vitest";
import {collectionFixture} from "../../../../packages/persistence/test/pipeline-workflow-collection-fixture.js";
import {produceWorkflowOutput} from "../../src/utility/composition/pipeline-workflow-output.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
it.each(["succeeded","unknown"])("does not reenter submit/materializer for original %s submit without a collection intent or retained recovery route",async status=>{
 const root=await mkdtemp(join(tmpdir(),"onepix-workflow-gap-"));try{
 const {owner}=collectionFixture(),request=owner.provider_request,call_id=`provider_${hash({task_id:owner.run.task_id,capability:"workflow",correlation_id:request.correlation_id}).slice(0,48)}`,parent={task_id:owner.run.task_id,operation_id:"operation_original",provider_snapshot:{digest:owner.submit.provider_snapshot_digest}},state={operations:[{id:parent.operation_id,provider_calls:[{id:call_id,status,result_ref:owner.submit.result_ref,capability:"workflow",request_digest:hash(request),provider_snapshot_digest:parent.provider_snapshot.digest}]}]};
 const scope={run:owner.run,owner:{id:owner.storyboard_owner.id,run:owner.run,request:owner.request,request_digest:owner.request_digest},checkpoint:owner.checkpoint,plan:owner.plan,creationOwner:{parent},creation:{state}},perform=vi.fn(async()=>{throw Error("original_submit_path_reentered");});
 await expect(produceWorkflowOutput({options:{root},lease:{},scope,frame:0,part:0,role:"animation",request,descriptor:owner.descriptor,admit:async()=>scope,perform} as never,new AbortController().signal)).rejects.toThrow(/original_submit_unavailable/);
 expect(perform).not.toHaveBeenCalled();
 }finally{await rm(root,{recursive:true,force:true});}
});
