import {createHash} from "node:crypto";
import {expect,it} from "vitest";
import {messageCatalogs} from "../../src/renderer/src/localization/catalogs.js";
import {requireCreationManagementIntent} from "../../../../packages/node-engine/src/internal/utility/resources/resource-management-intent.js";
it.each(["zh-CN","en-US"] as const)("binds a receipt restore to its explicit identity and global scope: %s",locale=>{
 const catalog=messageCatalogs[locale],scope={kind:"project" as const,project_id:`project_${"a".repeat(26)}`},message=catalog["resourceActivity.restoreRequest"].replace("{kind}",catalog["resourceActivity.kind.media"]).replace("{id}","cup").replace("{scope}",catalog["library.scope.global"]);
 const execution={task_session_id:"task",access:{actor:"agent" as const,task_scope:scope,allow_global:true,allow_global_write:true},management_evidence:{task_session_id:"task",event_id:"restore",sequence:1,message,digest:createHash("sha256").update(message).digest("hex"),scope}};
 expect(requireCreationManagementIntent(execution,{kind:"asset",action:"restore",scope:{kind:"global"},target:{id:"cup",name:"Cup",name_ambiguous:true}}).event_id).toBe("restore");
});
