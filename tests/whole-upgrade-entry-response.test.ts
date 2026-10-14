import {expect,it} from "vitest";
import {completedCurrentCreation,type EntryRecord} from "./support/current-entry-response.js";
const request:EntryRecord={event:"request",id:22,channel:"task-session:create-agent",request:{task_session_id:"fresh"}};
it("does not admit a detail read while the current create is still pending",()=>{expect(completedCurrentCreation([request],new Set())).toBeUndefined();});
it("requires the same successful create response and preserves foreign or early snapshots",()=>{
 const early=[request,{event:"response",id:23,channel:request.channel,response:{ok:true,value:{task_session_id:"foreign"}}}] as EntryRecord[];
 expect(completedCurrentCreation(early,new Set())).toBeUndefined();
 const complete=[...early,{event:"response",id:22,channel:request.channel,response:{ok:true,value:{task_session_id:"fresh"}}}] as EntryRecord[];
 expect(completedCurrentCreation(complete,new Set())).toBe("fresh");expect(early).toHaveLength(2);expect(completedCurrentCreation(complete,new Set(["fresh"]))).toBeUndefined();
});
it("reports an actual rejected create without issuing another operation",()=>{expect(()=>completedCurrentCreation([request,{event:"response",id:22,channel:request.channel,response:{ok:false,error:{code:"unavailable",retryable:true}}}],new Set())).toThrow("Current create failed");});
