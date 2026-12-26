import {sameResourceRevision,type ResourceDescriptor,type ResourceRevisionRef} from "@onepix/domain";
import type {TaskResourceTarget} from "@onepix/contracts";
import {sourceIdentity as skillIdentity} from "./task-source-composition.js";
import { BookOpen, Palette, Puzzle, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {TaskSourcePopover} from "./TaskSourcePopover.js";
import type { TaskSourceLabelListener } from "./task-source-attachments.js";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

type AgentSkillLibraryApi = OnePixApi["taskResources"];

export interface AgentSkillPickerProps {
  readonly disabled?: boolean;
  readonly resourceApi: AgentSkillLibraryApi;
  readonly target:TaskResourceTarget;
  readonly kind?:"knowledge"|"skill"|"style";
  readonly onChange: (selected: readonly ResourceRevisionRef[]) => void;
  readonly onValidityChange?: (valid: boolean) => void;
  readonly selected: readonly ResourceRevisionRef[];
  readonly onResourceLabels?: TaskSourceLabelListener | undefined;
}

type LoadState = "error" | "idle" | "loading" | "ready";
type SelectableSkillSummary = ResourceDescriptor;

export function AgentSkillPicker({
  disabled = false,
  resourceApi, target, kind="skill",
  onChange,
  onValidityChange,
  selected,
  onResourceLabels,
}: AgentSkillPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const copyPrefix = kind === "knowledge" ? "agent.knowledgePicker" : kind === "style" ? "agent.stylePicker" : "agent.skillPicker";
  const ResourceIcon = kind === "knowledge" ? BookOpen : kind === "style" ? Palette : Puzzle;
  const allSelected=selected;
  const [records, setRecords] = useState<readonly SelectableSkillSummary[]>([]);
  const [state, setState] = useState<LoadState>("idle");

  const generation=useRef(0);
  const targetKey=JSON.stringify(target);
  const MAX_AGENT_SKILLS=kind==="skill"?64:kind==="style"?1:32;
  useLayoutEffect(()=>{generation.current++;setRecords([]);setState("idle");return()=>{generation.current++;};},[resourceApi,targetKey,kind]);
  const load = useCallback(async (): Promise<void> => {
    const token=++generation.current;
    setState("loading");
    try {
      const found:ResourceDescriptor[]=[];
      let cursor:import("@onepix/domain").ResourceCatalogCursor|undefined;
      do {
        const result=await resourceApi.list({target,kind,...(cursor?{cursor}:{})});
        if(token!==generation.current)return;
        if(result.kind!=="list")throw Error("Invalid resource response");
        found.push(...result.page.items);cursor=result.page.next_cursor;
        if(found.length>4096)throw Error("Resource catalog exceeds this picker limit");
      }while(cursor);
      const effective=found.filter(record=>(kind!=="style"||!record.style_type||record.style_type==="preset")&&!selected.some(ref=>sameResourceRevision(ref,record.ref))&&record.status.lifecycle==="live"&&record.status.requested_enabled&&record.status.effective_ref&&sameResourceRevision(record.ref,record.status.effective_ref));
      const checked=await Promise.all(allSelected.map(async ref=>{try{const result=await resourceApi.resolve({target,ref});return result.kind==="resolve"?result.descriptor:undefined;}catch{return undefined;}}));
      if(token!==generation.current)return;
      for(const record of checked)if(record&&record.status.lifecycle==="live"&&record.status.requested_enabled&&record.status.effective_ref&&sameResourceRevision(record.ref,record.status.effective_ref)&&!effective.some(item=>sameResourceRevision(item.ref,record.ref))){if(!record.style_type||record.style_type==="preset"||kind!=="style")effective.push(record);}
      if(kind==="style")effective.sort((a,b)=>Number(b.applicability.tags.includes("recommended"))-Number(a.applicability.tags.includes("recommended")));
      setRecords(effective);setState("ready");
    } catch {
      if(token!==generation.current)return;
      setRecords([]);setState("error");
    }
  }, [resourceApi,targetKey,kind,selected]);

  const selectedKey=JSON.stringify(allSelected);
  useEffect(() => { if(allSelected.length>0)void load(); }, [selectedKey,resourceApi,targetKey,kind]);

  const available = useMemo(
    () => new Map(records.map((record) => [skillIdentity(record.ref), record])),
    [records],
  );
  useEffect(() => {
    if (!onResourceLabels || state !== "ready") return;
    const descriptors: ResourceDescriptor[] = [];
    const unavailable: ResourceRevisionRef[] = [];
    for (const ref of allSelected) {
      const descriptor = available.get(skillIdentity(ref));
      if (descriptor) descriptors.push(descriptor);
      else unavailable.push(ref);
    }
    if (descriptors.length || unavailable.length) onResourceLabels(descriptors, unavailable);
    // Selection changes already start a load. Wait for its catalog before reporting availability.
  }, [available, onResourceLabels, state]);
  const selectionValid = allSelected.length === 0 || (
    state === "ready" && allSelected.every((reference) =>
      available.has(skillIdentity(reference))
    )
  );

  useEffect(() => {
    onValidityChange?.(selectionValid);
  }, [onValidityChange, selectionValid]);

  const toggle = useCallback((record: SelectableSkillSummary): void => {
    const reference = record.ref;
    const identity = skillIdentity(reference);
    if (selected.some((candidate) => skillIdentity(candidate) === identity)) {
      onChange(selected.filter((candidate) => skillIdentity(candidate) !== identity));
      return;
    }
    if (kind === "style" || selected.length < MAX_AGENT_SKILLS) {
      onResourceLabels?.([record]);
      onChange(kind === "style" ? [reference] : [...selected, reference]);
    }
  }, [onChange, onResourceLabels, selected, kind]);

  const remove = useCallback((reference: ResourceRevisionRef): void => {
    const identity = skillIdentity(reference);
    onChange(selected.filter((candidate) => skillIdentity(candidate) !== identity));
  }, [onChange, selected]);

  return (
    <div className="agent-skill-picker">
      <TaskSourcePopover sourceKind={kind === "skill" ? kind : undefined} triggerLabel={kind==="style"?t("renderStyles.heading"):t(`${copyPrefix}.add`)} label={t(`${copyPrefix}.label`)} icon={<ResourceIcon aria-hidden="true" size={16}/>} disabled={disabled} onOpen={()=>void load()}>
      {state === "loading" || state === "idle" ? (
        <p className="quiet-text" role="status">{t(`${copyPrefix}.loading`)}</p>
      ) : state === "error" ? (
        <div className="agent-skill-picker__state">
          <p className="error-text" role="alert">{t(`${copyPrefix}.error`)}</p>
          <button className="secondary-button" onClick={() => void load()} type="button">
            {t("common.retry")}
          </button>
        </div>
      ) : records.length === 0 ? (
        <p className="quiet-text">{t(`${copyPrefix}.empty`)}</p>
      ) : (
        <div className="agent-skill-picker__choices">
          {records.map((record) => {
            const identity = skillIdentity(record.ref);
            const checked = selected.some((candidate) =>
              skillIdentity(candidate) === identity
            );
            return (
              <label key={identity}>
                <input
                  checked={checked}
                  disabled={disabled || (kind !== "style" && !checked && selected.length >= MAX_AGENT_SKILLS)}
                  onChange={() => toggle(record)}
                  type="checkbox"
                />
                <span>{record.name}</span>
              </label>
            );
          })}
        </div>
      )}

      </TaskSourcePopover>

      {!onResourceLabels && selected.length > 0 ? (
        <div aria-label={t(`${copyPrefix}.selected`)} className="agent-skill-tags">
          {selected.map((reference) => {
            const record = available.get(skillIdentity(reference));
            const unavailable = state === "ready" && record === undefined;
            const label = record?.name ?? reference.id;
            return (
              <span className="agent-skill-tag" key={skillIdentity(reference)}>
                <span>
                  {label}
                  {unavailable ? ` · ${t(`${copyPrefix}.unavailable`)}` : ""}
                </span>
                <button
                  aria-label={t(`${copyPrefix}.remove`, { name: label })}
                  className="icon-button"
                  disabled={disabled}
                  onClick={() => remove(reference)}
                  type="button"
                >
                  <X aria-hidden="true" size={14} />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
