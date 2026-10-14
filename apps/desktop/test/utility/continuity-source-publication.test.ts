import {afterEach,expect,it,vi} from "vitest";
import {FilePipelineSourceStore} from "@onepix/persistence";
import {DesktopPipelineSourceOwner} from "../../src/utility/composition/pipeline-source-owner.js";
const task_id="task_continuity",digest="a".repeat(64),signal=new AbortController().signal;
const ref={schema_version:1,id:`res_${"a".repeat(26)}`,task_id,digest},artifact={schema_version:1,id:`art_${"a".repeat(26)}`,task_id,digest,kind:"image"};
const selection={kind:"creation-work",original:{id:"hero_artifact",revision:0},target:{role:"continuity",shot_id:"shot_1",pin_id:"hero",input_role:"reference_image"}};
afterEach(()=>vi.restoreAllMocks());
it.each(["exact","foreign-resource","wrong-request","wrong-logical","missing"])("authenticates %s continuity publication against the original source owner before production",async mode=>{
 const owner=new DesktopPipelineSourceOwner({root:"/dev/null"} as never),proof={selection,artifact,resource:ref,source_receipt:ref};
 const record={id:"source_owner",phase:"storyboard",run:{task_id,pipeline_id:"standard"},request_digest:mode==="wrong-request"?"b".repeat(64):digest,logical_selection:mode==="wrong-logical"?{...selection,original:{id:"other",revision:0}}:selection,intended:{artifact}};
 const verified=vi.spyOn(owner,"verifyReceipt").mockResolvedValue(record as never);
 const publication=vi.spyOn(FilePipelineSourceStore.prototype,"publication").mockResolvedValue(mode==="missing"?undefined:{artifact,source_receipt:ref,generation_resource:mode==="foreign-resource"?{...ref,id:`res_${"b".repeat(26)}`}:ref} as never);
 const call=()=>owner.verifyGenerationSource(proof as never,{task_id,pipeline_id:"standard",request_digest:digest},signal);
 if(mode==="exact")await expect(call()).resolves.toBeUndefined();else await expect(call()).rejects.toThrow("continuity_original_publication_mismatch");
 expect(verified).toHaveBeenCalledWith(ref,signal);expect(publication).toHaveBeenCalledWith("source_owner");
});
