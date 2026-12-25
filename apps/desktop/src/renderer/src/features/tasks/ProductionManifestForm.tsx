import type { TaskWorkspaceSelectionV1 } from "@onepix/contracts";
import { productionManifestRequestSchema, type ProductionManifestResult } from "@onepix/contracts/production-manifest";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OnePixApi } from "../../../../preload/api.js";
import { PREPARED_TASK_TTL_MS } from "../../../../shared/prepared-task.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { DirectFileReferenceValue, TaskFileReferenceTarget } from "./task-file-reference.js";

// Leave room for IPC transit. Only the host can authorize a prepared ID.
function stale(preparedAt: number) {
  const age = Date.now() - preparedAt;
  return age < 0 || age >= PREPARED_TASK_TTL_MS - 2_000;
}

const modes = ["creation.compose", "short-drama", "series-production", "episode-status"] as const;
type Mode = typeof modes[number];
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const episode = () => ({
  schema_version: 1, series_id: "series", requested_episode_ids: ["E01"],
  episodes: [{ episode_id: "E01", shots: [] }], max_new_video_calls: 0,
});
const initial = {
  "creation.compose": pretty({ width: 854, height: 480, fps: { numerator: 24, denominator: 1 }, clips: [] }),
  "short-drama": pretty(episode()),
  "series-production": pretty(episode()),
  "episode-status": pretty({ series_id: "series", episode_id: "E01" }),
};

function appendVideo(text: string, mode: Mode, file: DirectFileReferenceValue) {
  try {
    const body = JSON.parse(text);
    if (mode === "creation.compose") {
      if (!Array.isArray(body.clips)) return text;
      body.clips.push({ shot_id: "S" + (body.clips.length + 1), video: file.resource, source_start_frame: 0,
        duration_frames: 24, audio: "original" });
    } else if (mode !== "episode-status") {
      const shots = body.episodes.at(-1).shots;
      if (!Array.isArray(shots)) return text;
      shots.push({ shot_id: "S" + (shots.length + 1), take_id: "A", source: { kind: "locked", resource: file.resource } });
    }
    return pretty(body);
  } catch {
    // Keep an unfinished edit intact. The verified reference remains available below.
    return text;
  }
}

interface Props {
  workspace: TaskWorkspaceSelectionV1;
  disabled: boolean;
  prepare: OnePixApi["task"]["prepare"];
  submit: NonNullable<OnePixApi["task"]["productionManifest"]>;
  onReferenceTargetChange(value: TaskFileReferenceTarget | undefined): void;
  onBusyChange?(value: boolean): void;
  onStart?(): void;
}

type Draft = { mode: Mode; drafts: typeof initial; files: DirectFileReferenceValue[] };
type Edit = (change: (previous: Draft) => Draft) => void;
const blank: Draft = { mode: "creation.compose", drafts: initial, files: [] };

export function ProductionManifestForm({ visible = true, ...props }: Props & { visible?: boolean }) {
  // Retain editable inputs across project and tool changes within this draft.
  // A new draft remounts TaskWorkspace. Review and import authority never travel.
  const scope = props.workspace.project_id ?? "global";
  const [byScope, setByScope] = useState<Record<string, Draft>>({});
  const edit = useCallback<Edit>(change => {
    setByScope(previous => ({ ...previous, [scope]: change(previous[scope] ?? blank) }));
  }, [scope]);
  return visible ? <ScopedManifest key={scope} {...props} draft={byScope[scope] ?? blank} edit={edit} /> : null;
}

function ScopedManifest({
  workspace, disabled, prepare, submit, onReferenceTargetChange, onBusyChange, onStart,
  draft: { mode, drafts, files }, edit,
}: Props & { draft: Draft; edit: Edit }) {
  const { t } = useI18n();
  const [review, setReview] = useState<{ result: ProductionManifestResult; preparedAt?: number; preparedId?: string; renewed?: boolean }>();
  const result = review?.result;
  const batches = new Map<string,string>();
  if (result?.task_id && result.preflight_digest) batches.set(result.task_id,result.preflight_digest);
  for (const shot of result?.shots ?? []) {
    if (shot.batch_id && shot.preflight_digest) batches.set(shot.batch_id,shot.preflight_digest);
  }
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const current = useRef(false);
  const editing = drafts[mode];
  const lookup = mode === "episode-status";
  const unavailable = mode !== "creation.compose" && !workspace.project_id;
  const reset = () => { setReview(undefined); setError(undefined); setSubmitted(false); };
  const update = (text: string) => {
    edit(previous => ({ ...previous, drafts: { ...previous.drafts, [mode]: text } }));
    reset();
  };

  // The preflight digest also covers the human-readable workspace title.
  // A rename can invalidate it even though the media and JSON are unchanged.
  useEffect(() => {
    setReview(undefined);
    setError(undefined);
  }, [workspace.display_title, workspace.output_policy]);

  useLayoutEffect(() => {
    if (lookup || disabled || busy || unavailable) return;
    let live = true;
    onReferenceTargetChange({
      kind: "direct", prepareReference: prepare,
      scope: workspace.project_id ? { kind: "project", project_id: workspace.project_id } : { kind: "global" },
      accepts: mime => ["video/mp4", "video/quicktime", "audio/wav", "audio/mp4", "audio/mpeg"].includes(mime),
      importPurpose: () => "compose",
      receive(file) {
        if (!live || current.current) return;
        const video = file.mediaType.startsWith("video/");
        edit(previous => ({
          ...previous,
          files: [...previous.files, file],
          drafts: video
            ? { ...previous.drafts, [mode]: appendVideo(previous.drafts[mode], mode, file) }
            : previous.drafts,
        }));
        if (video) reset();
      },
    });
    return () => { live = false; onReferenceTargetChange(undefined); };
  }, [lookup, disabled, busy, unavailable, mode, editing, edit, prepare, onReferenceTargetChange,
    workspace.project_id, workspace.display_title, workspace.output_policy]);

  async function run(start: boolean) {
    if (current.current || disabled || unavailable || submitted) return;
    current.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError(undefined);
    let task_id: string | undefined;
    try {
      const input: unknown = JSON.parse(editing);
      if (lookup) {
        const request = productionManifestRequestSchema.parse({
          ...(input && typeof input === "object" ? input : {}), action: "episode-status", project_id: workspace.project_id,
        });
        setReview({ result: await submit(request) });
        return;
      }
      const preflight = async (reuse?: { task_id: string; preparedAt: number; report: ProductionManifestResult }) => {
        const preparedAt = reuse?.preparedAt ?? Date.now();
        task_id = reuse?.task_id ?? (await prepare()).task_id;
        const check = productionManifestRequestSchema.parse({ action: "preflight", pipeline_id: mode, task_id, workspace, input });
        if (check.action !== "preflight") throw Error();
        return { check, preparedAt, report: reuse?.report ?? await submit(check) };
      };
      // The ID and its digest are one review. Expiry can happen while a user
      // reads a report or while preflight is still running. Refresh at most
      // once, before any start, and always return for explicit confirmation.
      const expired = review?.preparedAt !== undefined && stale(review.preparedAt);
      let checked = await preflight(!expired && start && result?.ready && review?.preparedId && review.preparedAt !== undefined
        ? { task_id: review.preparedId, report: result, preparedAt: review.preparedAt } : undefined);
      const renewed = expired || stale(checked.preparedAt);
      if (renewed && !expired) checked = await preflight();
      const { check, report, preparedAt } = checked;
      setReview({ result: report, preparedAt, preparedId: check.task_id, renewed });
      if (!start || renewed || !report.ready) return;
      const request = productionManifestRequestSchema.parse({
        ...check, action: "start",
        input: check.pipeline_id === "creation.compose" ? check.input : { ...check.input, preflight_digest: report.preflight_digest },
      });
      setSubmitted(true);
      task_id = report.task_id ?? task_id;
      onStart?.();
      setReview({ result: await submit(request) });
    } catch (reason) {
      setError(reason instanceof SyntaxError || (reason instanceof Error && reason.name === "ZodError")
        ? t("manifest.invalid") : t("manifest.failed", { task: task_id ?? "" }));
    } finally {
      current.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  return <section className="quick-create-form production-manifest">
    <label className="field-label">{t("manifest.mode")}
      <select value={mode} disabled={busy || disabled} onChange={event => {
        const selected = event.currentTarget.value as Mode;
        edit(previous => ({ ...previous, mode: selected }));
        reset();
      }}>
        {modes.map(value => <option key={value} value={value}>{t(`manifest.${value}`)}</option>)}
      </select>
    </label>
    {unavailable ? <p role="status">{t("manifest.project")}</p> : null}
    <label className="field-label">{t("manifest.json")}
      <textarea rows={13} spellCheck={false} maxLength={2_000_000} value={editing}
        disabled={busy || disabled} onChange={event => update(event.currentTarget.value)} />
    </label>
    <small>{t(lookup ? "manifest.lookupHelp" : mode === "creation.compose" ? "manifest.cutHelp" : "manifest.episodeHelp")}</small>
    {files.map(file => <details key={file.resource.id}>
      <summary>{file.displayName}</summary>
      <textarea rows={4} readOnly aria-label={file.displayName} value={pretty(file.resource)} />
    </details>)}
    <div className="quick-create-actions">
      <button type="button" className="secondary-button" disabled={busy || disabled || unavailable || submitted}
        onClick={() => void run(false)}>{t(lookup ? "manifest.lookup" : "manifest.preflight")}</button>
      {!lookup && <button type="button" className="action-button" disabled={busy || disabled || unavailable || submitted}
        onClick={() => void run(true)}>{t("manifest.start")}</button>}
    </div>
    {busy && <span role="status">{t("manifest.busy")}</span>}
    {error && <span role="alert">{error}</span>}
    {review?.renewed && result?.ready && <p role="status">{t("manifest.renewed")}</p>}
    {result && <div className="manifest-report" aria-live="polite">
      <strong>{result.status} {result.task_id}</strong>
      {Array.from(batches, ([id, digest]) => <details key={id}>
        <summary>preflight_digest · {id}</summary>
        <code>{digest}</code>
      </details>)}
      {result.render_frames !== undefined && <p>{t("manifest.frames", { frames: result.render_frames })}</p>}
      {result.estimated_new_video_calls !== undefined && <p>{t("manifest.calls", { count: result.estimated_new_video_calls })}
        {result.estimated_cost?.kind === "unknown" && t("manifest.costUnknown")}</p>}
      {result.estimated_planning_calls !== undefined && <p>{t("manifest.planning", { count: result.estimated_planning_calls })}</p>}
      {result.requires_composition && <p>{t("manifest.requiresCut")}</p>}
      {result.review_seams?.map((seam, i) => <p key={i}>{seam.episode_id} · {seam.left} → {seam.right}</p>)}
      {result.issues?.map((item, i) => <p key={i}>{[item.episode_id, item.shot_id, item.source, item.path?.join("."), item.code].filter(Boolean).join(" · ")}</p>)}
      {result.seams?.map(seam => <button key={seam.frame} type="button" className="secondary-button" disabled={busy || disabled}
        onClick={() => update(pretty({ ...JSON.parse(editing), range: { start_frame: seam.start_frame, end_frame: seam.end_frame } }))}>
        {t("manifest.seam")} {seam.from} → {seam.to}
      </button>)}
      {result.shots?.map((shot, i) => <p key={i}>{[shot.episode_id, shot.shot_id, shot.take_id, shot.state ?? shot.status,
        shot.provider_id, shot.model_id, shot.resolution, shot.duration === undefined ? undefined : shot.duration + "s",
        shot.next_action, shot.task_id].filter(Boolean).join(" · ")}
        {shot.lookup && shot.reason === "original_request_required" &&
          <span> · {t("manifest.replayBatch", { task: shot.lookup.task_id })}</span>}
        {shot.lookup && shot.reason === "dependency_incomplete" &&
          <span> · {t("manifest.checkDependency", { task: shot.lookup.task_id })}</span>}
      </p>)}
      {result.task_session_id && <p>{result.task_session_id}</p>}
      {result.next_action && <p>{result.next_action}</p>}
    </div>}
  </section>;
}
