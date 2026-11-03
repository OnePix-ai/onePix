import {createHash} from "node:crypto";
import {afterEach,expect,it,vi} from "vitest";
import {canonicalCreationValue} from "@onepix/application";
import {FileCreationSourceAdoptionStore} from "@onepix/persistence";
import {createCreatorSourceCommands} from "../../src/utility/task-session/creation-source-adoption.js";
const digest=(value:unknown)=>createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
afterEach(()=>vi.restoreAllMocks());
function fixture(sourceTool="browser.download"){
 const task_session_id=`task_session_${"a".repeat(26)}`,operation_id="download-original",input={schema_version:1,import_operation_id:digest({task_session_id,operation_id})};
 const events=[{event_id:"source_decision",payload:{type:"model.decision",decision:{type:"command",tool:{id:sourceTool,version:"1.0.0"}}}},{event_id:"source_action",payload:{type:"action.intent",operation_id,decision_event_id:"source_decision"}}];
 const sourceAdmission=vi.fn(),read=vi.spyOn(FileCreationSourceAdoptionStore.prototype,"get").mockResolvedValue(undefined);
 const options={entry:{dependencies:{root:"/unused"},journal:{visit:async(_id:string,visit:(e:unknown)=>void)=>{for(const e of events)visit(e);}}},taskSessionId:task_session_id,binding:{resolve:async()=>({task_session_id,original:{document:{id:"work_original"}},revalidate:async()=>{}})},resources:{},artifacts:{},sourceAdmission};
 const command=createCreatorSourceCommands(options as never)[0]!;
 return{command,input,read,sourceAdmission};
}
it("rejects a browser download ID before adoption effects and explains the valid artifact route",async()=>{
 const s=fixture();
 for(const recovering of [false,true])expect(await s.command.preflight!(s.input,{signal:new AbortController().signal} as never,recovering)).toMatchObject({code:"source_adoption_workspace_import_required",retryable:true,message:expect.stringContaining("media.artifact")});
 expect(s.sourceAdmission).not.toHaveBeenCalled();
});
it("leaves an original workspace import to native admission",async()=>{
 const s=fixture("workspace.import");
 expect(await s.command.preflight!(s.input,{signal:new AbortController().signal} as never,false)).toBeUndefined();
});
it("does not classify reserved adoption or unreadable evidence as proven unapplied",async()=>{
 const s=fixture();s.read.mockResolvedValue({source:{}} as never);
 expect(await s.command.preflight!(s.input,{signal:new AbortController().signal} as never,true)).toBeUndefined();
 s.read.mockRejectedValue(Error("unreadable original"));
 await expect(s.command.preflight!(s.input,{signal:new AbortController().signal} as never,true)).rejects.toThrow("unreadable original");
});
