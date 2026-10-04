import {it,expect} from "vitest";
import {ipcChannels,type IpcChannel} from "@onepix/contracts";
import {createOnePixApi} from "../../src/preload/api.js";
it("exposes only named typed resource reads and import, rejecting renderer grants and host authority before invocation",async()=>{
 const calls:{channel:IpcChannel;request:unknown}[]=[];
 const api=createOnePixApi({async invoke(channel,request){calls.push({channel,request});return {ok:true,value:{kind:"import",descriptor:null}};},subscribe(){return()=>{};}});
 await expect(api.taskResources.importKnowledge({target:{kind:"workspace"}})).resolves.toEqual({kind:"import",descriptor:null});
 expect(calls).toEqual([{channel:ipcChannels.taskResourcesImport,request:{target:{kind:"workspace"}}}]);
 for(const extra of [{path:"/private/file"},{grant_id:"fake"},{actor:"user"},{operation_id:"resource_operation_forged"},{scope:{kind:"global"}}])await expect(api.taskResources.importKnowledge({target:{kind:"workspace"},...extra} as never)).rejects.toThrow();
 expect(calls).toHaveLength(1);
});
it("exposes strict settings reads and rejects actor, raw path, evidence and operation spoofing",async()=>{
 const calls:unknown[]=[];
 const api=createOnePixApi({async invoke(channel,request){calls.push({channel,request});return {ok:true,value:{kind:"settings",value:{kind:"pending",action:null,running:false}}};},subscribe(){return()=>{};}});
 const request={target:{kind:"workspace" as const},action:{kind:"pending" as const}};
 expect(await api.taskResources.settings(request)).toMatchObject({kind:"settings",value:{kind:"pending"}});
 expect(calls).toEqual([{channel:ipcChannels.taskResourcesSettings,request}]);
 for(const extra of [{actor:"user"},{path:"/private/source"},{operation_id:"resource_operation_forged"},{system_protected:true}])await expect(api.taskResources.settings({...request,...extra} as never)).rejects.toThrow();
 expect(calls).toHaveLength(1);
});
