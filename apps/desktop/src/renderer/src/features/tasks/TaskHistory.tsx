import { History, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { TaskSessionHistoryItemV1 as Item, TaskSessionHistoryQueryV1 as Query,
  TaskSessionHistoryReferenceV1 as Reference } from "@onepix/contracts";
import { matchInputSource } from "@onepix/dsh-integration/client";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { DetailDialog } from "./ConversationDetails.js";
import type { ComposerSource } from "./ComposerPopover.js";
import "./task-history.css";

interface Options {
  api: Pick<OnePixApi,"taskSession">;
  projectId: string | null;
  taskId?: string;
  text: string;
  onChange(text:string): void;
  onPickSource(kind:ComposerSource): void;
  disabled: boolean;
  readOnly?: boolean;
  onLocate?(sequence:number): void;
}
type Location = NonNullable<Query["cursor"]>;
const identity = (item:Location) => item.task_session_id + ":" + item.sequence;
const locationOf = ({task_session_id,sequence}:Location) => ({task_session_id,sequence});
const asReference = (item:Item):Reference => ({
  ...locationOf(item), sha256:item.sha256, ...(item.offset ? {offset:item.offset} : {}),
  ...(item.archived ? {include_archived:true} : {}),
});
const titleOf = (item:Item) => item.display_title + " · #" + item.sequence;

export function useTaskHistory(options: Options) {
  const {api, taskId, projectId, text, onChange, disabled, onPickSource} = options;
  const {t} = useI18n();
  const scope = JSON.stringify([taskId,projectId]);
  const [draft,setDraft] = useState<{scope:string;items:Item[]}>({scope,items:[]});
  const items = draft.scope === scope ? draft.items : [];
  const [open,setOpen] = useState<{scope:string; project:boolean; token?:string}>();
  useEffect(() => { setDraft({scope,items:[]}); setOpen(undefined); },[scope]);
  const readOnly = disabled || !!options.readOnly;
  const hit = useMemo(()=>readOnly ? null : matchInputSource(text),[text,readOnly]);
  const matches = hit && hit.query.length <= 192;
  const reset = () => { setDraft({scope,items:[]}); setOpen(undefined); };
  function select(next:Item[], removeToken=false) {
    setDraft({scope,items:next});
    // Invalidate any pending send bound to a previous reference selection.
    onChange(removeToken && hit && open?.token === text ? text.slice(0,hit.start) : text);
    setOpen(undefined);
  }
  function pick(kind:ComposerSource) {
    if (hit) onChange(text.slice(0,hit.start));
    onPickSource(kind);
  }
  return {
    references:items.map(asReference), reset,
    button:<button type="button" className="task-history-button" title={t("taskHistory.open")}
      aria-label={t("taskHistory.open")} onClick={()=>setOpen({scope,project:!taskId})}>
      <History size={16} aria-hidden/>
    </button>,
    header:<>
      {matches && <div className="task-history-choices">
        {hit.trigger === "/" ? <button type="button" onClick={()=>pick("skill")}>{t("agent.skillPicker.add")}</button> : <>
          <button type="button" onClick={()=>setOpen({scope,project:true,token:text})}>{t("taskHistory.search")}</button>
          <button type="button" onClick={()=>pick("shot")}>{t("agent.shots.open")}</button>
          <button type="button" onClick={()=>pick("material")}>{t("creation.referenceMaterials")}</button>
        </>}
      </div>}
      {!!items.length && <div className="task-history-choices">{items.map(item=>
        <button key={identity(item)} type="button" disabled={disabled}
          aria-label={t("taskHistory.remove",{title:titleOf(item)})} onClick={()=>select(items.filter(value=>value!==item))}>
          <span>{titleOf(item)}</span><X size={14} aria-hidden/>
        </button>)}</div>}
      {open?.scope === scope && <Picker api={api} projectId={projectId} taskId={taskId}
        initialProject={open.project} initialText={open.token === text && hit ? hit.query : ""}
        close={()=>setOpen(undefined)} selected={items} disabled={readOnly} locate={options.onLocate}
        quote={item=>select([...items,item],true)}/>}
    </>,
  };
}

interface PickerProps extends Pick<Options,"api"|"projectId"|"disabled"> {
  taskId:string|undefined;
  initialProject:boolean;
  initialText:string;
  selected:Item[];
  close():void;
  locate:Options["onLocate"];
  quote(item:Item):void;
}
function Picker({api,projectId,taskId,initialProject,initialText,selected,close,quote,locate,disabled}:PickerProps) {
  const {t} = useI18n();
  const [project,setProject] = useState(initialProject);
  const [input,setInput] = useState(initialText);
  const [archived,setArchived] = useState(false);
  const [pages,setPages] = useState<Location[]>([]);
  const [source,setSource] = useState<Item>();
  const [result,setResult] = useState<{items:Item[];next_cursor?:Location|undefined}>();
  const [failed,setFailed] = useState(false);
  const query = input.trim(), outline = !project && !query;
  useEffect(()=>{
    let live = true;
    const cursor = pages.at(-1);
    const history:Query = {
      scope:project ? "project" : "current", ...(project && archived ? {include_archived:true} : {}),
      ...(source ? {mode:"context",target:{...locationOf(source),...(source.offset ? {offset:source.offset} : {})}}
        : {mode:outline?"outline":"search", ...(query ? {query} : {}), ...(cursor ? {cursor} : {})}),
    };
    setFailed(false);
    setResult(undefined);
    const load = async () => {
      const response = taskId
        ? await api.taskSession.get({schema_version:1,task_session_id:taskId,history})
        : await api.taskSession.list({schema_version:1,project_id:projectId,history});
      if (!live) return;
      if (!response.history || source && !response.history.items.some(item=>identity(item)===identity(source) && item.sha256===source.sha256))
        throw Error("history_source_unavailable");
      setResult(response.history);
    };
    const timer = setTimeout(()=>void load().catch(()=>{if(live)setFailed(true);}),query && !source ? 220 : 0);
    return ()=>{live=false; clearTimeout(timer);};
  },[api,taskId,projectId,query,project,archived,pages,source,outline]);
  const allowed = selected.length<4 && !selected.some(item=>source && identity(item)===identity(source));
  return <DetailDialog title={t("taskHistory.open")} onClose={close}>
    <div className="task-history-picker">
      {source ? <div className="task-history-actions">
        <button type="button" className="secondary-button" onClick={()=>setSource(undefined)}>{t("taskHistory.back")}</button>
        <strong>{titleOf(source)}</strong>
      </div> : <>
        {taskId && <div className="task-history-actions">{[false,true].map(value=>
          <button key={String(value)} type="button" aria-pressed={project===value}
            onClick={()=>{setProject(value);setPages([]);}}>{t(value?"taskHistory.project":"taskHistory.current")}</button>)}</div>}
        <input type="search" maxLength={192} value={input} aria-label={t("taskHistory.placeholder")}
          placeholder={t("taskHistory.placeholder")} onChange={e=>{setInput(e.currentTarget.value);setPages([]);}}/>
        {project && <label><input type="checkbox" checked={archived}
          onChange={e=>{setArchived(e.currentTarget.checked);setPages([]);}}/> {t("taskHistory.archived")}</label>}
        {outline && <strong>{t("taskHistory.outline")}</strong>}
      </>}
      {failed ? <p role="alert">{t("taskHistory.failed")}</p> : !result ? <p>{t("taskHistory.loading")}</p> :
        !result.items.length ? <p>{t("taskHistory.empty")}</p> :
        <div className="task-history-results">{result.items.map(item=>{
          const current = source && identity(source)===identity(item);
          const content = <><small>{item.display_title} · {t("taskHistory.turn",{number:item.turn})} · {item.role==="user"?t("taskHistory.you"):"Agent"} · #{item.sequence}
            {item.archived && " · "+t("taskHistory.archive")}</small><span>{item.excerpt}</span></>;
          return source ? <article key={identity(item)} aria-current={!!current}>{content}</article> :
            <button key={identity(item)} type="button" onClick={()=>setSource(item)}>{content}</button>;
        })}</div>}
      {source && result && <div className="task-history-actions">
        {locate && taskId===source.task_session_id && <button type="button" className="secondary-button"
          onClick={()=>{close(); locate(source.sequence);}}>{t("taskHistory.jump")}</button>}
        <button type="button" className="primary-button" disabled={disabled || !allowed}
          onClick={()=>quote(source)}>{t("taskHistory.quote")}</button>
        {!allowed && <small>{t("taskHistory.limit")}</small>}
      </div>}
      {!source && <div className="task-history-actions">
        {pages.length>0 && <button type="button" onClick={()=>setPages(pages.slice(0,-1))}>{t("taskHistory.previous")}</button>}
        {result?.next_cursor && <button type="button" onClick={()=>setPages([...pages,result.next_cursor!])}>{t("taskHistory.next")}</button>}
      </div>}
    </div>
  </DetailDialog>;
}
