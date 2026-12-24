import {useLayoutEffect,useMemo,useRef,useState} from "react";
import {Paperclip} from "lucide-react";
import {workspaceGrantPathPolicy,workspacePathAllows,type WorkspacePathPermissionV1} from "@onepix/agent-contracts";
import type {ProjectFileNodeV1,WorkspaceFileScopeV1,WorkspaceGrantViewV1} from "@onepix/contracts";
import type {TaskAgentFileReference} from "@onepix/domain";
import type {OnePixApi} from "../../../../preload/api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {ProjectFileTree} from "../projects/ProjectFileTree.js";
import {useProjectFileActions,workspaceRootFileSelection} from "../projects/useProjectFileActions.js";
import {TaskSourcePopover} from "./TaskSourcePopover.js";

export interface AgentFileContextControls {
 readonly api:OnePixApi["project"];
 readonly scope:WorkspaceFileScopeV1;
 readonly taskSessionId?:string;
 readonly permissions?:readonly WorkspacePathPermissionV1[]|undefined;
 readonly references:readonly TaskAgentFileReference[];
 readonly onAdd:(reference:TaskAgentFileReference)=>void|Promise<void>;
}

/** Select only native-indexed workspace nodes. External file import keeps its existing custody path. */
export function AgentContextPicker({context,disabled,importDisabled,onImport}:{context:AgentFileContextControls;disabled:boolean;importDisabled:boolean;onImport:()=>void}):React.JSX.Element{
 const {t}=useI18n(),[selected,setSelected]=useState<ProjectFileNodeV1>(),[grant,setGrant]=useState<WorkspaceGrantViewV1>();
 const [open, setOpen] = useState(false);
 const scopeKey=JSON.stringify(context.scope),receiver=useRef(context.onAdd);receiver.current=context.onAdd;
 useLayoutEffect(()=>{setSelected(undefined);},[context.api,scopeKey,context.taskSessionId]);
 useLayoutEffect(() => {
  // Each open needs a fresh grant. A disabled popover closes without calling onClose.
  setGrant(undefined);
  if (disabled) setOpen(false);
  if (!open || disabled || !context.taskSessionId || !context.api.getWorkspaceGrant) return;
  let current = true;
  void context.api.getWorkspaceGrant(context.taskSessionId).then(
   value => { if (current) setGrant(value); },
   () => { if (current) setGrant(undefined); },
  );
  return () => { current = false; };
 }, [context.api, scopeKey, context.taskSessionId, disabled, open]);
 const target=useMemo(()=>({kind:"creation" as const,scope:context.scope,...(context.taskSessionId?{taskSessionId:context.taskSessionId}:{}),receive:(reference:TaskAgentFileReference)=>receiver.current(reference)}),[scopeKey,context.taskSessionId]);
 const allowed=!selected?false:context.taskSessionId?!!grant&&!grant.revoked&&workspacePathAllows(workspaceGrantPathPolicy(grant),selected.relative_path,"read"):workspacePathAllows({readable_prefixes:[""],writable_prefixes:[],path_permissions:context.permissions??[]},selected.relative_path,"read");
 const actions=useProjectFileActions({api:context.api,available:!disabled&&context.references.length<16,node:selected,referenceTarget:target,scope:context.scope,revision:scopeKey,referenceAllowed:allowed});
 return <TaskSourcePopover triggerLabel={t("agent.action.addContext")} label={t("agent.files.picker")} icon={<Paperclip aria-hidden="true" size={16}/>} disabled={disabled} popupClassName="agent-context-picker"
  onOpen={() => setOpen(true)} onClose={() => setOpen(false)}>
  <ProjectFileTree api={context.api} scope={context.scope} selectedNodeId={selected?.node_id} onSelect={setSelected} onSelectRoot={()=>setSelected(workspaceRootFileSelection(t(context.scope.kind==="project"?"workspace.files.projectRoot":"workspace.files.globalRoot")))} onInvalidate={()=>setSelected(undefined)}/>
  {actions.referenceFailed?<p className="inline-error" role="alert">{t("workspace.files.referenceFailed")}</p>:null}
  <div className="agent-context-picker__actions">
   <button className="secondary-button" type="button" disabled={disabled||importDisabled} onClick={onImport}>{t("agent.files.importExternal")}</button>
   <button className="secondary-button" type="button" disabled={!actions.canReference||actions.referenceBusy} onClick={actions.reference}>{t("workspace.files.referenceTask")}</button>
  </div>
 </TaskSourcePopover>;
}
