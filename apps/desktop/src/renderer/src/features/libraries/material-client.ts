import {materialValueSchema,type MaterialActionV1,type MaterialValueV1,type MaterialFileValue} from "@onepix/contracts/materials";
import type {ResourceScope,AssetVersionRefV1} from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
export type MaterialSelection={mode:"existing";version:AssetVersionRefV1}|{mode:"create";operation_id:string}|{mode:"import";operation_id:string;picked:Extract<MaterialFileValue,{kind:"picked"}>};
export const nextMaterialOperation=()=>`material_operation_${crypto.randomUUID().replaceAll("-","")}`;
export async function requestMaterial(api:OnePixApi["taskResources"],scope:ResourceScope,action:MaterialActionV1):Promise<MaterialValueV1>{
 const result=await api.settings({target:{kind:"workspace",...(scope.kind==="project"?{project_id:scope.project_id}:{})},action:{kind:"material",action}});
 if(result.kind==="error")throw Error(result.code);
 if(result.kind!=="settings"||result.value.kind!=="material")throw Error("material_response_invalid");return materialValueSchema.parse(result.value.value);
}
