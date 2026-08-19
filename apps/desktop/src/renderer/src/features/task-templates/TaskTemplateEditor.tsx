import type { RendererProjectSummaryV1 } from "@onepix/contracts";
import {
  defaultTaskTemplateDraft,
  type ProjectId,
  type TaskTemplateDraftV1,
  type TaskTemplateKind,
  type TaskTemplateRecordV1,
} from "@onepix/domain";
import { X } from "lucide-react";
import { useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";

type EditorMode = "copy" | "create" | "edit";

interface TaskTemplateEditorProps {
  readonly api: OnePixApi["taskTemplates"];
  readonly mode: EditorMode;
  readonly onCancel: () => void;
  readonly onSaved: (record: TaskTemplateRecordV1) => void;
  readonly projects: readonly RendererProjectSummaryV1[];
  readonly record?: TaskTemplateRecordV1;
}

const KINDS = [
  "agent",
  "script",
  "assets",
  "avatar",
  "motion",
  "transfer",
  "batch",
] as const satisfies readonly TaskTemplateKind[];

export function TaskTemplateEditor({
  api,
  mode,
  onCancel,
  onSaved,
  projects,
  record,
}: TaskTemplateEditorProps): React.JSX.Element {
  const { t } = useI18n();
  const availableProjects = projects.filter(({ availability }) =>
    availability === "available"
  );
  const initialProjectId = record?.project_id ?? availableProjects[0]?.project_id ?? "";
  const [projectId, setProjectId] = useState(initialProjectId);
  const [name, setName] = useState(
    mode === "copy" && record !== undefined
      ? `${record.display_name} ${t("taskTemplates.copySuffix")}`
      : record?.display_name ?? "",
  );
  const [description, setDescription] = useState(record?.description ?? "");
  const [taskTitle, setTaskTitle] = useState(record?.task_display_title ?? t("workspace.newTask"));
  const [draft, setDraft] = useState<TaskTemplateDraftV1>(
    record?.draft ?? defaultTaskTemplateDraft("script"),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"conflict" | "invalid" | "save">();
  const title = t(mode === "edit"
    ? "taskTemplates.editor.edit"
    : mode === "copy"
    ? "taskTemplates.editor.copy"
    : "taskTemplates.editor.create");

  const save = async (): Promise<void> => {
    if (saving) return;
    if (
      projectId === "" ||
      name.trim() === "" ||
      taskTitle.trim() === "" ||
      (draft.kind === "agent" && draft.goal.trim() === "")
    ) {
      setError("invalid");
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const common = {
        description: description.trim(),
        display_name: name.trim(),
        draft,
        task_display_title: taskTitle.trim(),
      };
      const saved = mode === "edit" && record !== undefined
        ? await api.update({
          ...common,
          expected_revision: record.revision,
          task_template_id: record.task_template_id,
        })
        : await api.create({ ...common, project_id: projectId as ProjectId });
      onSaved(saved);
    } catch (candidate) {
      const code = candidate !== null && typeof candidate === "object"
        ? Reflect.get(candidate, "code")
        : undefined;
      setError(code === "TASK_TEMPLATE_CONFLICT" ? "conflict" : "save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      aria-label={title}
      aria-modal="true"
      className="task-template-dialog"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) onCancel();
      }}
      role="dialog"
    >
      <header className="task-template-dialog-heading">
        <div>
          <p className="section-kicker">{t("taskTemplates.kicker")}</p>
          <h2>{title}</h2>
        </div>
        <button
          aria-label={t("common.close")}
          className="icon-button"
          disabled={saving}
          onClick={onCancel}
          title={t("common.close")}
          type="button"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </header>
      <form
        className="task-template-editor"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="task-template-editor-scroll">
          <div className="task-template-editor-grid">
            <label>
              <span>{t("taskTemplates.project")}</span>
              <select
                aria-label={t("taskTemplates.project")}
                disabled={mode === "edit" || saving}
                onChange={(event) => setProjectId(event.currentTarget.value)}
                value={projectId}
              >
                {availableProjects.length === 0 ? (
                  <option value="">{t("taskTemplates.noAvailableProject")}</option>
                ) : availableProjects.map((project) => (
                  <option key={project.project_id} value={project.project_id}>
                    {project.display_name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t("taskTemplates.name")}</span>
              <input
                aria-label={t("taskTemplates.name")}
                disabled={saving}
                maxLength={128}
                onChange={(event) => setName(event.currentTarget.value)}
                value={name}
              />
            </label>
            <label className="task-template-editor-wide">
              <span>{t("taskTemplates.description")}</span>
              <textarea
                aria-label={t("taskTemplates.description")}
                disabled={saving}
                maxLength={500}
                onChange={(event) => setDescription(event.currentTarget.value)}
                rows={3}
                value={description}
              />
            </label>
            <label>
              <span>{t("taskTemplates.taskTitle")}</span>
              <input
                aria-label={t("taskTemplates.taskTitle")}
                disabled={saving}
                maxLength={256}
                onChange={(event) => setTaskTitle(event.currentTarget.value)}
                value={taskTitle}
              />
            </label>
            <label>
              <span>{t("taskTemplates.kind")}</span>
              <select
                aria-label={t("taskTemplates.kind")}
                disabled={saving}
                onChange={(event) => {
                  setDraft(defaultTaskTemplateDraft(
                    event.currentTarget.value as TaskTemplateKind,
                  ));
                  setError(undefined);
                }}
                value={draft.kind}
              >
                {KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`taskTemplates.kind.${kind}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <DraftFields disabled={saving} draft={draft} onChange={setDraft} />
          {error === undefined ? null : (
            <p className="inline-error" role="alert">
              {t(error === "conflict"
                ? "taskTemplates.error.conflict"
                : error === "invalid"
                ? "taskTemplates.error.invalid"
                : "taskTemplates.error.save")}
            </p>
          )}
        </div>
        <div className="task-template-dialog-actions">
          <button
            className="secondary-button"
            disabled={saving}
            onClick={onCancel}
            type="button"
          >
            {t("common.cancel")}
          </button>
          <button className="action-button" disabled={saving} type="submit">
            {t(mode === "edit"
              ? "taskTemplates.save"
              : mode === "copy"
              ? "taskTemplates.createCopy"
              : "taskTemplates.create")}
          </button>
        </div>
      </form>
    </div>
  );
}

function DraftFields({
  disabled,
  draft,
  onChange,
}: {
  readonly disabled: boolean;
  readonly draft: TaskTemplateDraftV1;
  readonly onChange: (draft: TaskTemplateDraftV1) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const number = (
    label: string,
    value: number,
    update: (value: number) => void,
    options: { max: number; min: number; step?: number },
  ) => (
    <label>
      <span>{label}</span>
      <input
        aria-label={label}
        disabled={disabled}
        max={options.max}
        min={options.min}
        onChange={(event) => update(event.currentTarget.valueAsNumber)}
        step={options.step ?? 1}
        type="number"
        value={value}
      />
    </label>
  );

  if (draft.kind === "agent") {
    return (
      <label className="task-template-editor-draft task-template-editor-wide">
        <span>{t("taskTemplates.field.goal")}</span>
        <textarea
          aria-label={t("taskTemplates.field.goal")}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, goal: event.currentTarget.value })}
          rows={5}
          value={draft.goal}
        />
      </label>
    );
  }

  return (
    <div className="task-template-editor-draft">
      {draft.kind === "script" ? (
        <>
          <label className="task-template-editor-wide">
            <span>{t("tasks.script")}</span>
            <textarea disabled={disabled} onChange={(event) => onChange({ ...draft, text: event.currentTarget.value })} rows={5} value={draft.text} />
          </label>
          <TextField disabled={disabled} label={t("tasks.title")} onChange={(title) => onChange({ ...draft, title })} value={draft.title} />
          <label><span>{t("tasks.modeGroup")}</span><select disabled={disabled} onChange={(event) => onChange({ ...draft, mode: event.currentTarget.value as typeof draft.mode })} value={draft.mode}><option value="generate">{t("tasks.mode.generate")}</option><option value="fixed">{t("tasks.mode.fixed")}</option></select></label>
          {number(t("tasks.scenes"), draft.n_scenes, (n_scenes) => onChange({ ...draft, n_scenes }), { max: 100, min: 1 })}
          <label><span>{t("tasks.splitMode")}</span><select disabled={disabled} onChange={(event) => onChange({ ...draft, split_mode: event.currentTarget.value as typeof draft.split_mode })} value={draft.split_mode}><option value="paragraph">{t("tasks.split.paragraph")}</option><option value="line">{t("tasks.split.line")}</option><option value="sentence">{t("tasks.split.sentence")}</option></select></label>
          {number(t("tasks.speechSpeed"), draft.speech_speed, (speech_speed) => onChange({ ...draft, speech_speed }), { max: 2, min: 0.5, step: 0.1 })}
          {number(t("tasks.minimumPromptWords"), draft.min_prompt_words, (min_prompt_words) => onChange({ ...draft, min_prompt_words }), { max: 10_000, min: 0 })}
          {number(t("tasks.maximumPromptWords"), draft.max_prompt_words, (max_prompt_words) => onChange({ ...draft, max_prompt_words }), { max: 10_000, min: 0 })}
          {number(t("tasks.fps"), draft.fps, (fps) => onChange({ ...draft, fps }), { max: 120, min: 1 })}
          {number(t("tasks.runningHubConcurrency"), draft.concurrency, (concurrency) => onChange({ ...draft, concurrency }), { max: 8, min: 1 })}
          <label><span>{t("tasks.bgmMode")}</span><select disabled={disabled} onChange={(event) => onChange({ ...draft, bgm_mode: event.currentTarget.value as typeof draft.bgm_mode })} value={draft.bgm_mode}><option value="loop">{t("tasks.bgm.loop")}</option><option value="truncate">{t("tasks.bgm.truncate")}</option></select></label>
          {number(t("tasks.bgmVolume"), draft.bgm_volume, (bgm_volume) => onChange({ ...draft, bgm_volume }), { max: 1, min: 0, step: 0.05 })}
        </>
      ) : draft.kind === "assets" ? (
        <>
          <label className="task-template-editor-wide"><span>{t("tasks.assets.direction")}</span><textarea disabled={disabled} onChange={(event) => onChange({ ...draft, intent: event.currentTarget.value })} rows={5} value={draft.intent} /></label>
          <TextField disabled={disabled} label={t("tasks.title")} onChange={(title) => onChange({ ...draft, title })} value={draft.title} />
          {number(t("tasks.assets.duration"), draft.target_duration_seconds, (target_duration_seconds) => onChange({ ...draft, target_duration_seconds }), { max: 120, min: 15 })}
        </>
      ) : draft.kind === "avatar" ? (
        <>
          <label><span>{t("tasks.avatar.modeGroup")}</span><select disabled={disabled} onChange={(event) => onChange({ ...draft, mode: event.currentTarget.value as typeof draft.mode })} value={draft.mode}><option value="product">{t("tasks.avatar.mode.product")}</option><option value="custom">{t("tasks.avatar.mode.custom")}</option></select></label>
          <TextField disabled={disabled} label={t("tasks.avatar.productName")} onChange={(product_name) => onChange({ ...draft, product_name })} value={draft.product_name} />
          <label className="task-template-editor-wide"><span>{t("tasks.avatar.narration")}</span><textarea disabled={disabled} onChange={(event) => onChange({ ...draft, script: event.currentTarget.value })} rows={5} value={draft.script} /></label>
          {number(t("tasks.speechSpeed"), draft.speech_speed, (speech_speed) => onChange({ ...draft, speech_speed }), { max: 2, min: 0.5, step: 0.1 })}
          <TextField disabled={disabled} label={t("tasks.avatar.voice")} onChange={(voice_id) => onChange({ ...draft, voice_id })} value={draft.voice_id} />
          <TextField disabled={disabled} label={t("tasks.avatar.direction")} onChange={(user_direction) => onChange({ ...draft, user_direction })} value={draft.user_direction} />
        </>
      ) : draft.kind === "motion" || draft.kind === "transfer" ? (
        <label className="task-template-editor-wide"><span>{t(draft.kind === "motion" ? "tasks.motion.prompt" : "tasks.transfer.prompt")}</span><textarea disabled={disabled} onChange={(event) => onChange({ ...draft, prompt: event.currentTarget.value })} rows={5} value={draft.prompt} /></label>
      ) : (
        <>
          <label className="task-template-editor-wide"><span>{t("tasks.batch.topics")}</span><textarea disabled={disabled} onChange={(event) => onChange({ ...draft, topics: event.currentTarget.value })} rows={6} value={draft.topics} /></label>
          <TextField disabled={disabled} label={t("tasks.batch.titlePrefix")} onChange={(title_prefix) => onChange({ ...draft, title_prefix })} value={draft.title_prefix} />
          {number(t("tasks.scenes"), draft.n_scenes, (n_scenes) => onChange({ ...draft, n_scenes }), { max: 100, min: 1 })}
          {number(t("tasks.batch.narrationMinimumWords"), draft.narration_min_words, (narration_min_words) => onChange({ ...draft, narration_min_words }), { max: 10_000, min: 0 })}
          {number(t("tasks.batch.narrationMaximumWords"), draft.narration_max_words, (narration_max_words) => onChange({ ...draft, narration_max_words }), { max: 10_000, min: 0 })}
          {number(t("tasks.minimumPromptWords"), draft.min_prompt_words, (min_prompt_words) => onChange({ ...draft, min_prompt_words }), { max: 10_000, min: 0 })}
          {number(t("tasks.maximumPromptWords"), draft.max_prompt_words, (max_prompt_words) => onChange({ ...draft, max_prompt_words }), { max: 10_000, min: 0 })}
        </>
      )}
    </div>
  );
}

function TextField({
  disabled,
  label,
  onChange,
  value,
}: {
  readonly disabled: boolean;
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}): React.JSX.Element {
  return (
    <label>
      <span>{label}</span>
      <input disabled={disabled} onChange={(event) => onChange(event.currentTarget.value)} value={value} />
    </label>
  );
}
