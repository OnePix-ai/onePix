import {afterEach,expect,it,vi} from "vitest";
import {defaultStyleLayout,type StyleSourceBody} from "@onepix/domain";
import {FileSystemStylePreparationStore} from "@onepix/persistence";
import {DesktopSystemStylePreparation} from "../../src/utility/resources/system-style-preparation.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
vi.mock("../../../../packages/node-engine/src/internal/utility/resources/host.js",()=>({createDesktopStyleResourceServices:()=>({projections:{},owner:{}})}));
afterEach(()=>vi.restoreAllMocks());
function fixture(sourceOnly=false){
 const style={kind:"style" as const,id:"selected-custom",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)},run={task_id:"task_original",created_at:"2026-10-02T00:00:00Z",pipeline_id:"standard",pipeline_version:"1.0.0",origin:{kind:"standalone"},provider_invocation_scope:"direct"},request={schema_version:1,pipeline_id:"standard",pipeline_version:"1.0.0",input:{}},choice={schema_version:1,id:`pipeline_style_${compositionDigest(run)}`,run,request,request_digest:compositionDigest(request),style,policy:{kind:"explicit"}};
 const body:StyleSourceBody=sourceOnly?{schema_version:2,style_type:"art",description:"",spec:{schema_version:1,medium:"watercolor",palette:"",texture:"",lighting:"",details:"",reference_images:[],native_preset:null,policy:{importance:"preferred",mechanisms:["prompt-guidance"]}}}:{schema_version:2,style_type:"layout",description:"",spec:defaultStyleLayout};
 const revision={metadata:{ref:style},body},current={content:revision,state:{status:{lifecycle:"live",requested_enabled:true,effective_ref:style,validation:{state:"passed"},projection:{state:sourceOnly?"not_required":"ready"}}}};
 const read=vi.spyOn(FileSystemStylePreparationStore.prototype,"getChoice").mockResolvedValue(choice as never),source={readRevision:vi.fn(async()=>({status:"ok",value:revision})),get:vi.fn(async()=>({status:"ok",value:current}))},inventory={isSystemId:vi.fn(()=>false)};
 const host=new DesktopSystemStylePreparation({root:"/private/tmp/quality-style-choice-constructor",tasksRoot:"/private/tmp/quality-style-choice-constructor/tasks",workspaces:{load:async()=>({output_policy:"global"})},sources:{repositories:{style:source},inventory,policies:{style:"d".repeat(64)}},clock:{now:()=>new Date()}} as never);
 return {host,run,request,style,choice,read,current,source,inventory};
}
it.each([false,true])("authenticates the retained exact choice and immutable custom revision without preparation (sourceOnly=%s)",async sourceOnly=>{
 const h=fixture(sourceOnly);await expect(h.host.verifyChoice(h.run as never,h.request as never,h.style,new AbortController().signal)).resolves.toBeUndefined();expect(h.source.readRevision).toHaveBeenCalledTimes(1);
});
it("keeps a pinned source readable when a newer candidate is saved",async()=>{
 const h=fixture();h.current.content={...h.current.content,metadata:{ref:{...h.style,revision:2,digest:"b".repeat(64)}}};h.current.state.status.projection.state="pending";
 await expect(h.host.verifyChoice(h.run as never,h.request as never,h.style,new AbortController().signal)).resolves.toBeUndefined();
});
it.each(["missing","run","request","style","readiness","system-receipt"])("refuses %s choice proof",async mode=>{
 const h=fixture();if(mode==="missing")h.read.mockResolvedValue(undefined);if(mode==="run")h.choice.run={...h.choice.run,task_id:"task_foreign"};if(mode==="request")h.choice.request_digest="b".repeat(64);if(mode==="style")h.choice.style={...h.style,digest:"c".repeat(64)};if(mode==="readiness")h.current.state.status.projection.state="failed";
 if(mode==="system-receipt"){h.inventory.isSystemId.mockReturnValue(true);vi.spyOn(FileSystemStylePreparationStore.prototype,"get").mockResolvedValue(undefined);}
 await expect(h.host.verifyChoice(h.run as never,h.request as never,h.style,new AbortController().signal)).rejects.toThrow();
});
