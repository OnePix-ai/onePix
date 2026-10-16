import {styleSelectionReferences,sameResourceRevision,type StyleSelection,type ResourceDescriptor,type ResourceRevisionRef} from "@onepix/domain";
import type {TaskResourceTarget} from "@onepix/contracts";
import {sourceIdentity as skillIdentity} from "./task-source-composition.js";
import { BookOpen, Palette, Puzzle, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

type AgentSkillLibraryApi = OnePixApi["taskResources"];

export interface AgentSkillPickerProps {
  readonly styleSelection?: StyleSelection;
  readonly onStyleSelectionChange?: (selection:StyleSelection)=>void;
  readonly disabled?: boolean;
  readonly resourceApi: AgentSkillLibraryApi;
  readonly target:TaskResourceTarget;
  readonly kind?:"knowledge"|"skill"|"style";
  readonly onChange: (selected: readonly ResourceRevisionRef[]) => void;
  readonly onValidityChange?: (valid: boolean) => void;
  readonly selected: readonly ResourceRevisionRef[];
}

type LoadState = "error" | "idle" | "loading" | "ready";
interface PopupLayout {
  readonly left: number;
  readonly maxHeight: number;
  readonly top: number;
  readonly width: number;
}
type SelectableSkillSummary = ResourceDescriptor;

export function AgentSkillPicker({
  disabled = false,
  resourceApi, target, kind="skill",
  onChange,
  onValidityChange,
  selected, styleSelection, onStyleSelectionChange,
}: AgentSkillPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const copyPrefix = kind === "knowledge" ? "agent.knowledgePicker" : kind === "style" ? "agent.stylePicker" : "agent.skillPicker";
  const ResourceIcon = kind === "knowledge" ? BookOpen : kind === "style" ? Palette : Puzzle;
  const popupId = useId();
  const [open, setOpen] = useState(false);
  const [popupLayout, setPopupLayout] = useState<PopupLayout>();
  const [leafRecords,setLeafRecords]=useState<readonly ResourceDescriptor[]>([]);
  const allSelected=kind==="style"&&styleSelection?styleSelectionReferences(styleSelection):selected;
  const [records, setRecords] = useState<readonly SelectableSkillSummary[]>([]);
  const [state, setState] = useState<LoadState>("idle");
  const popupRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const generation=useRef(0);
  const targetKey=JSON.stringify(target);
  const MAX_AGENT_SKILLS=kind==="skill"?64:kind==="style"?1:32;
  useLayoutEffect(()=>{generation.current++;setRecords([]);setLeafRecords([]);setState("idle");return()=>{generation.current++;};},[resourceApi,targetKey,kind]);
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
      const leaves=found.filter(record=>record.style_type&&record.style_type!=="preset"&&record.status.lifecycle==="live"&&record.status.requested_enabled&&record.status.effective_ref&&sameResourceRevision(record.ref,record.status.effective_ref));
      for(const record of checked)if(record&&record.status.lifecycle==="live"&&record.status.requested_enabled&&record.status.effective_ref&&sameResourceRevision(record.ref,record.status.effective_ref)&&!effective.some(item=>sameResourceRevision(item.ref,record.ref))){if(!record.style_type||record.style_type==="preset"||kind!=="style")effective.push(record);else if(!leaves.some(item=>sameResourceRevision(item.ref,record.ref)))leaves.push(record);}
      setLeafRecords(leaves);
      if(kind==="style")effective.sort((a,b)=>Number(b.applicability.tags.includes("recommended"))-Number(a.applicability.tags.includes("recommended")));
      setRecords(effective);setState("ready");
    } catch {
      if(token!==generation.current)return;
      setRecords([]);setState("error");
    }
  }, [resourceApi,targetKey,kind,selected,styleSelection]);

  const selectedKey=JSON.stringify(allSelected);
  useEffect(() => { if(allSelected.length>0)void load(); }, [selectedKey,resourceApi,targetKey,kind]);

  const close = useCallback((restoreFocus: boolean): void => {
    setOpen(false);
    setPopupLayout(undefined);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const update = (): void => {
      const popup = popupRef.current;
      const trigger = triggerRef.current;
      if (popup === null || trigger === null) return;
      const gap = 8;
      const margin = 16;
      const maximumHeight = 420;
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const triggerRect = trigger.getBoundingClientRect();
      const width = Math.min(360, Math.max(0, viewportWidth - (margin * 2)));
      const maximumLeft = Math.max(margin, viewportWidth - margin - width);
      const left = Math.min(maximumLeft, Math.max(margin, triggerRect.right - width));
      const availableAbove = Math.max(0, triggerRect.top - gap - margin);
      const availableBelow = Math.max(0, viewportHeight - triggerRect.bottom - gap - margin);
      const naturalHeight = Math.min(maximumHeight, popup.scrollHeight);
      const opensAbove = availableAbove >= Math.min(naturalHeight, 160) ||
        availableAbove >= availableBelow;
      const maxHeight = Math.min(
        maximumHeight,
        opensAbove ? availableAbove : availableBelow,
      );
      const renderedHeight = Math.min(naturalHeight, maxHeight);
      const top = opensAbove
        ? triggerRect.top - gap - renderedHeight
        : triggerRect.bottom + gap;
      setPopupLayout({ left, maxHeight, top, width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, records.length, state]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [close, open]);

  useEffect(() => {
    if (disabled && open) close(false);
  }, [close, disabled, open]);

  const available = useMemo(
    () => new Map(records.map((record) => [skillIdentity(record.ref), record])),
    [records],
  );
  const selectionValid = allSelected.length === 0 || (
    state === "ready" && allSelected.every((reference) =>
      available.has(skillIdentity(reference))||leafRecords.some(record=>sameResourceRevision(record.ref,reference))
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
    if (selected.length < MAX_AGENT_SKILLS) onChange([...selected, reference]);
  }, [onChange, selected]);

  const remove = useCallback((reference: ResourceRevisionRef): void => {
    const identity = skillIdentity(reference);
    onChange(selected.filter((candidate) => skillIdentity(candidate) !== identity));
  }, [onChange, selected]);

  return (
    <div className="agent-skill-picker">
      <button
        aria-controls={popupId}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="agent-attachment-button"
        disabled={disabled}
        onClick={() => {setOpen((current) => !current);if(!open)void load();}}
        ref={triggerRef}
        title={kind==="style"?t("renderStyles.heading"):t(`${copyPrefix}.add`)}
        type="button"
      >
        <ResourceIcon aria-hidden="true" size={16} />
        {kind==="style"?t("renderStyles.heading"):t(`${copyPrefix}.add`)}
      </button>

      {selected.length > 0 ? (
        <div aria-label={t(`${copyPrefix}.selected`)} className="agent-skill-tags">
          {selected.map((reference) => {
            const record = available.get(skillIdentity(reference));
            const unavailable = state === "ready" && record === undefined;
            const label = record?.name ?? reference.id;
            return (
              <span className="agent-skill-tag" key={skillIdentity(reference)}>
                <span>
                  {label} · {reference.revision}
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

      {open ? createPortal(
        <div
          className="agent-skill-picker__backdrop"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) close(true);
          }}
        >
          <div
            aria-label={t(`${copyPrefix}.label`)}
            className="agent-skill-picker__popup"
            id={popupId}
            ref={popupRef}
            role="dialog"
            style={popupLayout === undefined
              ? { visibility: "hidden" }
              : popupLayout}
          >
            <div className="agent-skill-picker__heading">
              <strong>{t(`${copyPrefix}.label`)}</strong>
              <button
                aria-label={t("common.close")}
                className="icon-button"
                onClick={() => close(true)}
                type="button"
              >
                <X aria-hidden="true" size={14} />
              </button>
            </div>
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
                        disabled={disabled || (!checked && selected.length >= MAX_AGENT_SKILLS)}
                        onChange={() => toggle(record)}
                        type="checkbox"
                      />
                      <span>{record.name}</span>
                      <small>{record.ref.revision}</small>
                    </label>
                  );
                })}
              </div>
            )}
            {kind==="style"&&styleSelection&&onStyleSelectionChange&&state==="ready"?<details>
              <summary>{t("styleAssets.advancedComponents")}</summary>
              {(["layout","brand","art","camera"] as const).map(slot=><label className="settings-field" key={slot}>
                {t(`styleAssets.type.${slot}`)}
                <select aria-label={t(`styleAssets.type.${slot}`)} disabled={disabled} value={styleSelection.components?.[slot]===null?"clear":styleSelection.components?.[slot]?JSON.stringify(styleSelection.components[slot]):"inherit"} onChange={event=>{
                  const components={...styleSelection.components};
                  if(event.target.value==="inherit")delete components[slot];
                  else components[slot]=event.target.value==="clear"?null:{...leafRecords.find(record=>JSON.stringify(record.ref)===event.target.value)!.ref,kind:"style"};
                  onStyleSelectionChange({...styleSelection,components});
                }}>
                  <option value="inherit">{t("styleAssets.inherit")}</option><option value="clear">{t(slot==="layout"?"styleAssets.neutralLayout":"styleAssets.none")}</option>
                  {leafRecords.filter(record=>record.style_type===slot).map(record=><option key={skillIdentity(record.ref)} value={JSON.stringify(record.ref)}>{record.name} · {record.ref.revision}</option>)}
                </select>
              </label>)}
            </details>:null}
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
