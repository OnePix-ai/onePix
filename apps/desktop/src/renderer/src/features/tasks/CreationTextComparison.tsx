import { useRef, useState } from "react";
import { TextDifference } from "@onepix/dsh-integration/client";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import type { VideoCreationDocumentV2 } from "@onepix/domain";
import type { TaskSessionApi } from "../../../../preload/task-session-api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import "./creation-text-comparison.css";

type Comparison = NonNullable<TaskSessionDetailViewV1["creation_text_comparison"]>;
type Change = Comparison["changes"][number];

export function CreationTextComparison({api, taskId, work}: {
  api: Pick<TaskSessionApi, "get">;
  taskId: string;
  work: VideoCreationDocumentV2;
}) {
  const {t} = useI18n();
  const panel = useRef<HTMLDetailsElement>(null);
  const [from, setFrom] = useState(String(work.revision - 1));
  const [to, setTo] = useState(String(work.revision));
  const [result, setResult] = useState<Comparison | "loading" | "failed">();
  const pending = result === "loading";
  const valid = [from,to].every(value => /^\d+$/u.test(value) && Number(value) <= work.revision) && Number(from) !== Number(to);
  async function compare(offset?:number) {
    const selection = {from_revision:Number(from), to_revision:Number(to), ...(offset ? {offset} : {})};
    setResult("loading");
    try {
      const response = await api.get({schema_version:1, task_session_id:taskId, conversation_page_size:1,
        creation_text_comparison:selection});
      const page = response.creation_text_comparison;
      if (response.task_session_id !== taskId || !page || page.from_revision !== selection.from_revision ||
          page.to_revision !== selection.to_revision || page.offset !== selection.offset) throw Error("comparison_unavailable");
      setResult(page);
    } catch { setResult("failed"); }
  }
  function source(row: Change) {
    const shot = work.shots.findIndex(item => item.id === row.shot_id);
    const script = row.kind === "script" ? work.artifacts.reduce((latest,item,index,all) =>
      item.kind === "text" && item.id === row.source_id && item.revision > (all[latest]?.revision ?? -1) ? index : latest, -1) : -1;
    if (shot < 0 && script < 0) return;
    return {
      label:shot >= 0 ? t("creation.compare.shot",{index:shot+1}) : t("creation.compare.script"),
      open() {
        const selector = shot >= 0 ? `[data-work-shot="${shot}"]` : `[data-work-script="${script}"]`;
        const target = panel.current?.closest(".creation-work")?.querySelector<HTMLElement>(selector);
        if (!target) return;
        if (target instanceof HTMLDetailsElement) target.open = true;
        target.focus();
        target.scrollIntoView({block:"center"});
      },
    };
  }
  const names = {
    intent:t("creation.compare.intent"), action:t("creation.compare.action"), scene:t("creation.compare.scene"),
    narration:t("creation.work.audio.narration"), dialogue:t("creation.work.audio.dialogue"), title:t("creation.compare.title"),
    caption:t("creation.work.caption"), script:t("creation.work.scriptArtifact"),
  };
  return <details ref={panel} className="creation-text-comparison">
    <summary>{t("creation.compare.open")}</summary>
    <p>{t("creation.compare.range",{latest:work.revision})}</p>
    <div className="creation-actions">
      <label>{t("creation.compare.from")}<input type="number" min={0} max={work.revision} value={from} disabled={pending}
        onChange={event => { setFrom(event.target.value); setResult(undefined); }}/></label>
      <label>{t("creation.compare.to")}<input type="number" min={0} max={work.revision} value={to} disabled={pending}
        onChange={event => { setTo(event.target.value); setResult(undefined); }}/></label>
      <button type="button" disabled={!valid || pending} onClick={() => void compare()}>{t("creation.compare.submit")}</button>
    </div>
    {pending ? <p role="status">{t("creation.work.previewLoading")}</p> : result === "failed" ?
      <p role="alert">{t("creation.compare.unavailable")}</p> : result && <section aria-label={t("creation.compare.changes")}>
        {!result.changes.length && <p role="status">{t("creation.compare.empty")}</p>}
        {result.changes.map((row,index) => <article key={index}>
          <TextDifference heading={names[row.kind] + " · " + row.source_id} before={row.before} after={row.after}
            source={source(row)} labels={{
              before:t("creation.compare.source",{revision:result.from_revision}),
              after:t("creation.compare.source",{revision:result.to_revision}),
              copy:t("creation.compare.copy"), copied:t("conversation.trace.copied"),
              wrap:t("creation.compare.wrap"), unwrap:t("creation.compare.unwrap"),
              expand:count => t("creation.compare.expand",{count}), collapse:t("creation.compare.collapse"),
            }}/>
        </article>)}
        {result.offset !== undefined && <button type="button" onClick={() => void compare(Math.max(0, result.offset! - 32))}>{t("history.previousPage")}</button>}
        {result.next_offset !== undefined && <button type="button" onClick={() => void compare(result.next_offset)}>{t("history.nextPage")}</button>}
      </section>}
  </details>;
}
