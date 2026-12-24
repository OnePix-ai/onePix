import { ManagementAction } from "@onepix/dsh-integration/client";
import { useEffect, useState } from "react";
import type { SettingsResourceAction, SettingsResourceValue } from "@onepix/contracts";
import type { ResourceScope } from "@onepix/domain";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { settingsCall } from "./ResourceSettingsData.js";

type Status = Extract<SettingsResourceValue,{kind:"effect_status"}>;
export function PendingSettingsEffect({api,scope,action,running,effectOperationId,initialStatus,recovered=false,onRetry,onChanged}:{api:OnePixApi["taskResources"];scope:ResourceScope;action:SettingsResourceAction;running:boolean;effectOperationId?:string;initialStatus?:Status;recovered?:boolean;onRetry:()=>void;onChanged:()=>void}){
  const {t}=useI18n();
  const [status,setStatus]=useState<Status|undefined>(initialStatus);
  const [error,setError]=useState<string>();
  const effectKind=action.kind==="lifecycle"&&action.resource_kind==="skill"&&action.action==="validate"?"skill":action.kind==="lifecycle"&&action.resource_kind==="style"&&action.action==="rebuild_projection"?"style":undefined;
  const acceptStatus=(value:Status)=>{setStatus(previous=>!previous||previous.effect_operation_id!==value.effect_operation_id||value.revision>=previous.revision?value:previous);setError(undefined);};
  useEffect(()=>{if(initialStatus)acceptStatus(initialStatus);},[initialStatus]);
  useEffect(()=>{
    if(!effectKind||!effectOperationId||initialStatus?.phase==="completed")return;
    let live=true;
    void settingsCall(api,scope,{kind:"effect_status",resource_kind:effectKind,effect_operation_id:effectOperationId}).then(value=>{if(live&&value.kind==="effect_status")acceptStatus(value);}).catch(failure=>{if(live)setError(String(failure));});
    return()=>{live=false;};
  },[api,scope.kind,scope.kind==="project"?scope.project_id:"",effectKind,effectOperationId,initialStatus?.revision,initialStatus?.phase]);
  const cancel=async()=>{
    if(!effectKind||!effectOperationId)return;
    try{const value=await settingsCall(api,scope,{kind:"cancel_effect",resource_kind:effectKind,effect_operation_id:effectOperationId});if(value.kind!=="effect_status")throw Error("recovery_required");acceptStatus(value);onChanged();}
    catch(failure){setError(String(failure));}
  };
  const receipt=status?.completion_receipt??status?.original_receipt;
  const completedResult=status?.completion_receipt?.result;
  const passed=Boolean(status?.phase==="completed"&&completedResult&&"live" in completedResult&&completedResult.validation==="passed"&&(effectKind==="skill"||completedResult.projection==="ready"));
  const failed=Boolean(status?.phase==="completed"&&!passed);
  const heading=error?t("resourceSettings.effectStatusError"):status?.cancelled?t("resourceSettings.effectCancelled"):passed?t(effectKind==="style"?"resourceSettings.previewCompleted":"resourceSettings.validationCompleted"):failed?t("resourceSettings.effectIncomplete"):t("resourceSettings.effectPending");
  return <div className={`library-effect-status${error||failed?" library-effect-status-error":""}`} role={error||failed?"alert":"status"}>
    <p>{heading}</p>
    {receipt||status?.task_id?<details><summary>{t("resourceSettings.effectDetails")}</summary>{status?.task_id?<p>{status.task_id}</p>:null}{receipt?<p>{t("resourceSettings.effectReceipt",{operation:receipt.operation_id,revision:receipt.state_revision??0,result:"live" in receipt.result?`${receipt.result.validation}/${receipt.result.projection}`:"saved"})}</p>:null}</details>:null}
    {error?<p>{error}</p>:null}
    {effectKind&&effectOperationId&&status?.phase!=="completed"&&!status?.cancelled?<ManagementAction className="library-control" type="button" onClick={()=>void cancel()}>{t("common.cancel")}</ManagementAction>:null}
    {recovered?status?.cancelled?<ManagementAction className="library-control" type="button" disabled={running} onClick={onRetry}>{t("resourceSettings.startNewEffect")}</ManagementAction>:null:status?.phase!=="completed"?<ManagementAction className="library-control" type="button" disabled={running||status?.cancelled} onClick={onRetry}>{t("resourceSettings.retry")}</ManagementAction>:null}
  </div>;
}
