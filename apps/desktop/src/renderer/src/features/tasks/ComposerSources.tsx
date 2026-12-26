import { Clapperboard } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { TaskSessionDetailViewV1, TaskSessionPageViewV1 } from "@onepix/contracts";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { ComposerSource, SourceRequest } from "./ComposerPopover.js";
import { TaskSourcePopover } from "./TaskSourcePopover.js";

interface SourceOptions {
  api: Pick<OnePixApi, "taskSession">;
  projectId: string | null;
  text: string;
  onChange(text: string): void;
  disabled: boolean;
  detail?: TaskSessionDetailViewV1 | undefined;
}

/** Trigger the existing scoped pickers. Opening a picker never selects a source. */
export function useComposerSources(options: SourceOptions) {
  const {t} = useI18n();
  const request = useRef<SourceRequest["current"]>({});
  const label = t("agent.shots.open");
  const shotPicker = <TaskSourcePopover key={options.detail?.task_session_id ?? options.projectId}
    triggerLabel={label} label={label} icon={<Clapperboard aria-hidden size={16}/>}
    sourceKind="shot" disabled={options.disabled}>
    {close => <ShotChoices {...options} close={close}/>}
  </TaskSourcePopover>;
  return {request, shotPicker, pick(kind:ComposerSource) {
    if (!options.disabled) request.current[kind]?.();
  }};
}

function ShotChoices({api, projectId, text, onChange, detail, close}: SourceOptions & {close():void}) {
  const {t} = useI18n();
  const [task, setTask] = useState(detail?.task_session_id);
  const [cursor, setCursor] = useState<string>();
  const [page, setPage] = useState<TaskSessionPageViewV1>();
  const [selected, setSelected] = useState<TaskSessionDetailViewV1>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(false);
    setPage(undefined);
    setSelected(undefined);
    async function load() {
      if (!task) {
        const result = await api.taskSession.list({schema_version:1,project_id:projectId,page_size:50,...(cursor && {cursor})});
        if (active) setPage(result);
        return;
      }
      const response = await api.taskSession.get({schema_version:1,task_session_id:task,creation_shots:{project_id:projectId}});
      if (response.task_session_id !== task || (response.project_id ?? null) !== projectId || response.archived_at || !response.creation_shots) {
        throw Error("shot_reference_unavailable");
      }
      if (active) setSelected(response);
    }
    void load().catch(() => {if (active) setError(true);});
    return () => {active = false;};
  }, [api.taskSession, projectId, task, cursor, attempt]);

  const doc = selected?.creation_shots;
  const items = page?.items.filter(item => (item.project_id ?? null) === projectId && !item.archived_at);
  return <div className="agent-skill-picker__choices">
    {task && <button type="button" className="secondary-button" onClick={() => setTask(undefined)}>{t("agent.shots.tasks")}</button>}
    {error ? <><p role="alert">{t("agent.shots.unavailable")}</p>
      <button type="button" className="secondary-button" onClick={() => setAttempt(value => value+1)}>{t("common.retry")}</button></> :
      task && selected?.task_session_id === task ? doc?.items.length ?
        doc.items.map((shot,index) => <button key={shot.shot_id} type="button" className="secondary-button" onClick={() => {
          const ref = {task_session_id:task, document_revision:doc.document_revision, shot_id:shot.shot_id, intent:shot.intent};
          onChange([text.trimEnd(), t("agent.shots.reference") + " " + JSON.stringify(ref)].filter(Boolean).join("\n"));
          close();
        }}>{t("creation.work.shot",{index:index+1})} · {shot.intent}</button>) :
        <p role="status">{t("agent.shots.empty")}</p> :
      !task && items ? <>
        {!items.length && <p role="status">{t("history.empty")}</p>}
        {items.map(item => <button type="button" className="secondary-button" key={item.task_session_id}
          onClick={() => setTask(item.task_session_id)}>{item.display_title}</button>)}
        {page?.next_cursor && <button type="button" className="secondary-button" onClick={() => setCursor(page.next_cursor)}>{t("history.nextPage")}</button>}
      </> : <p role="status">{t("common.loading")}</p>}
  </div>;
}
