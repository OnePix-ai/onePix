import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {collectionFixture} from "../../../../packages/persistence/test/pipeline-workflow-collection-fixture.js";
import {executeWorkflowCollection} from "../../src/utility/composition/pipeline-workflow-collection-execution.js";
import {compositionDigest as hash} from "../../src/utility/media/creation-composition-authority.js";
it.each(["exact","known","unknown","wrong-bytes","cancelled","failed-collect"])("retains %s original collection intent and actual materializer outcome without redispatch",async mode=>{
 const {owner,result}=collectionFixture(),bytes=new Uint8Array([1,2,3]),digest=createHash("sha256").update(bytes).digest("hex"),artifact={...result.artifact,digest},record={...result.record,sha256:digest,size:3},probe={format:{duration:1,format_name:"mp4"},streams:[{codec_type:"video",codec_name:"h264",width:320,height:568}]},terminal={...result,artifact,record,probe},order:string[]=[],controller=new AbortController();
 const store={reserveWorkflowCollection:vi.fn(async()=>{order.push("reserve");return {owner,created:mode!=="known"&&mode!=="unknown"};}),workflowCollectionTerminal:vi.fn(async()=>mode==="known"?terminal:undefined),publishWorkflowCollection:vi.fn(async(value:unknown)=>{order.push("publish");return value;})},artifacts={list:async()=>[record],get:async()=>mode==="wrong-bytes"?new Uint8Array([9]):bytes},assertCurrent=vi.fn(async()=>{order.push("authority");}),collect=vi.fn(async()=>{order.push("collect");if(mode==="cancelled")controller.abort();if(mode==="failed-collect")throw Error("actual_collect_failed");return {artifact,path:record.path,size:record.size,probe};});
 const call=()=>executeWorkflowCollection({owner,store,artifacts,assertCurrent,collect} as never,controller.signal);
 if(mode==="exact"||mode==="known"){
  expect(await call()).toMatchObject({artifact,generation_proof:{kind:"workflow-collection",id:owner.id,terminal_digest:hash(terminal)}});
  if(mode==="exact"){expect(order.indexOf("reserve")).toBeLessThan(order.indexOf("collect"));expect(order.indexOf("collect")).toBeLessThan(order.indexOf("publish"));expect(store.publishWorkflowCollection).toHaveBeenCalledWith(terminal);}else expect(collect).not.toHaveBeenCalled();
 }else{await expect(call()).rejects.toThrow();expect(store.publishWorkflowCollection).not.toHaveBeenCalled();if(mode==="unknown")expect(collect).not.toHaveBeenCalled();}
});
