import { createStandardInput, type StandardDraftInputV1 } from "@onepix/application";
import type { TemplateSummary } from "@onepix/contracts";
import {
  defaultTaskTemplateDraft,
  pipelineRequestSchema,
  templateBundleRefSchema,
  type PipelineRequestV1,
  type ResourceRef,
  type TaskId,
  type TaskTemplateDraftV1,
  type TemplateBundleRef,
} from "@onepix/domain";
import { Music, Play, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import {
  matchesTemplateEntry,
  type TemplateEntryRequest,
} from "../templates/template-entry.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import type { DirectFileReferenceValue } from "./task-file-reference.js";

type Api = WorkspaceScopedOnePixApi;
type WorkflowCatalogEntry = Awaited<
  ReturnType<Api["providers"]["workflowCatalog"]>
>[number];

interface SelectedAudio {
  readonly displayName: string;
  readonly resource: ResourceRef;
}

export interface QuickCreateFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly fileReference?: DirectFileReferenceValue;
  readonly initialDraft?: Extract<TaskTemplateDraftV1, { readonly kind: "script" }>;
  readonly onPreparedTaskIdChange?: (taskId: TaskId | undefined) => void;
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly templateEntry?: TemplateEntryRequest;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision: number;
}

export function QuickCreateForm({
  active,
  api,
  fileReference,
  initialDraft,
  onPreparedTaskIdChange,
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  templateEntry,
  utilityReady,
  workflowCatalogRevision,
}: QuickCreateFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskTemplateDraft("script");
  const [bgm, setBgm] = useState<SelectedAudio>();
  const [bgmMode, setBgmMode] = useState<"loop" | "truncate">(draft.bgm_mode);
  const [bgmVolume, setBgmVolume] = useState(draft.bgm_volume);
  const [concurrency, setConcurrency] = useState(draft.concurrency);
  const [error, setError] = useState<MessageKey>();
  const [fps, setFps] = useState(draft.fps);
  const [loading, setLoading] = useState(true);
  const [maxPromptWords, setMaxPromptWords] = useState(draft.max_prompt_words);
  const [minPromptWords, setMinPromptWords] = useState(draft.min_prompt_words);
  const [mode, setMode] = useState<"fixed" | "generate">(draft.mode);
  const [nScenes, setNScenes] = useState(draft.n_scenes);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [referenceAudio, setReferenceAudio] = useState<SelectedAudio>();
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [selectionKey, setSelectionKey] = useState("");
  const [speechMode, setSpeechMode] = useState<"local" | "workflow">("local");
  const [speechWorkflowKey, setSpeechWorkflowKey] = useState("");
  const [speechSpeed, setSpeechSpeed] = useState(draft.speech_speed);
  const [splitMode, setSplitMode] = useState<"line" | "paragraph" | "sentence">(
    draft.split_mode,
  );
  const [starting, setStarting] = useState(false);
  const [templates, setTemplates] = useState<readonly TemplateSummary[]>([]);
  const [text, setText] = useState(draft.text);
  const [title, setTitle] = useState(draft.title);
  const [visualMode, setVisualMode] = useState<"deterministic" | "registered">("deterministic");
  const [visualWorkflowKey, setVisualWorkflowKey] = useState("");
  const [workflowCatalog, setWorkflowCatalog] = useState<readonly WorkflowCatalogEntry[]>([]);
  const [workflowCatalogLoadedRevision, setWorkflowCatalogLoadedRevision] =
    useState<number>();
  const importGeneration = useRef({ bgm: 0, reference: 0 });
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const templateGeneration = useRef(0);
  const workflowGeneration = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      prepareGeneration.current += 1;
      startGeneration.current += 1;
      templateGeneration.current += 1;
      workflowGeneration.current += 1;
      importGeneration.current.bgm += 1;
      importGeneration.current.reference += 1;
      startInFlight.current = false;
    };
  }, []);

  useEffect(() => {
    const generation = ++templateGeneration.current;
    void api.templates.list().then(
      (candidates) => {
        if (!mounted.current || generation !== templateGeneration.current) {
          return;
        }
        const visible = candidates.filter((template) => !template.hidden);
        const requested = templateEntry === undefined
          ? undefined
          : visible.find((template) => matchesTemplateEntry(template, templateEntry));
        setTemplates(visible);
        setSelectionKey((current) =>
          requested === undefined && visible.some((template) => templateKey(template) === current)
            ? current
            : requested === undefined && visible[0] === undefined
              ? ""
              : templateKey(requested ?? visible[0]!)
        );
      },
      () => {
        if (mounted.current && generation === templateGeneration.current) {
          setTemplates([]);
          setError("tasks.error.templatesUnavailable");
        }
      },
    );
  }, [api, templateEntry]);

  useEffect(() => {
    const generation = ++prepareGeneration.current;
    importGeneration.current.bgm += 1;
    importGeneration.current.reference += 1;
    setLoading(true);
    setPreparedTaskId(undefined);
    setBgm(undefined);
    setReferenceAudio(undefined);
    void api.task.prepare().then(
      (prepared) => {
        if (!mounted.current || generation !== prepareGeneration.current) {
          return;
        }
        setPreparedTaskId(prepared.task_id);
        setLoading(false);
      },
      () => {
        if (mounted.current && generation === prepareGeneration.current) {
          setLoading(false);
          setError("tasks.error.quickCreateUnavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

  useEffect(() => {
    onPreparedTaskIdChange?.(preparedTaskId as TaskId | undefined);
    return () => onPreparedTaskIdChange?.(undefined);
  }, [onPreparedTaskIdChange, preparedTaskId]);

  useEffect(() => {
    if (
      fileReference !== undefined &&
      fileReference.mediaType.startsWith("audio/") &&
      fileReference.resource.task_id === preparedTaskId
    ) {
      setReferenceAudio({
        displayName: fileReference.displayName,
        resource: fileReference.resource,
      });
    }
  }, [fileReference, preparedTaskId]);

  useEffect(() => {
    const generation = ++workflowGeneration.current;
    if (active) return;
    if (!utilityReady) {
      setWorkflowCatalog([]);
      setWorkflowCatalogLoadedRevision(undefined);
      return;
    }
    void api.providers.workflowCatalog().then(
      (entries) => {
        if (!mounted.current || generation !== workflowGeneration.current) return;
        const speech = workflowOptions(entries, "speech");
        setWorkflowCatalog(entries);
        setWorkflowCatalogLoadedRevision(workflowCatalogRevision);
        setSpeechWorkflowKey((current) => retainedWorkflowKey(current, speech));
      },
      () => {
        if (!mounted.current || generation !== workflowGeneration.current) return;
        setWorkflowCatalog([]);
        setWorkflowCatalogLoadedRevision(undefined);
        setSpeechWorkflowKey("");
        setVisualWorkflowKey("");
      },
    );
  }, [active, api, prepareCycle, recoveryCycle, utilityReady, workflowCatalogRevision]);

  const selectedTemplate = useMemo(
    () => templates.find((template) => templateKey(template) === selectionKey),
    [selectionKey, templates],
  );
  useEffect(() => {
    if (templateEntry === undefined) return;
    const requested = templates.find((template) =>
      matchesTemplateEntry(template, templateEntry)
    );
    if (requested !== undefined) {
      setSelectionKey(templateKey(requested));
    }
  }, [templateEntry, templates]);
  const speechWorkflows = useMemo(
    () => workflowOptions(workflowCatalog, "speech"),
    [workflowCatalog],
  );
  const visualCapability = selectedTemplate?.category === "image" ||
      selectedTemplate?.category === "video"
    ? selectedTemplate.category
    : undefined;
  const visualWorkflows = useMemo(
    () => visualCapability === undefined
      ? []
      : workflowOptions(workflowCatalog, visualCapability),
    [visualCapability, workflowCatalog],
  );
  useEffect(() => {
    setVisualWorkflowKey((current) => retainedWorkflowKey(current, visualWorkflows));
    if (visualWorkflows.length === 0) setVisualMode("deterministic");
  }, [visualWorkflows]);
  const selectedSpeechWorkflow = speechWorkflows.find(
    (entry) => workflowKey(entry) === speechWorkflowKey,
  );
  const selectedVisualWorkflow = visualWorkflows.find(
    (entry) => workflowKey(entry) === visualWorkflowKey,
  );

  const selectAudio = useCallback(async (slot: "bgm" | "reference") => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active) {
      return;
    }
    const generation = ++importGeneration.current[slot];
    setError(undefined);
    try {
      const selected = await api.resource.select(taskId, "audio");
      if (
        !mounted.current ||
        generation !== importGeneration.current[slot] ||
        preparedTaskId !== taskId
      ) {
        return;
      }
      const value = selected.resource === undefined || selected.display_name === undefined
        ? undefined
        : {
            displayName: selected.display_name,
            resource: selected.resource,
          };
      if (slot === "bgm") {
        setBgm(value);
      } else {
        setReferenceAudio(value);
      }
    } catch {
      if (mounted.current && generation === importGeneration.current[slot]) {
        setError("tasks.error.audioImport");
      }
    }
  }, [active, api, preparedTaskId]);

  const submit = async (): Promise<void> => {
    if (
      active ||
      startInFlight.current ||
      preparedTaskId === undefined ||
      selectedTemplate === undefined ||
      !utilityReady
    ) {
      return;
    }
    if (text.trim().length === 0) {
      setError("tasks.error.enterScript");
      return;
    }
    if (
      (speechMode === "workflow" && (
        workflowCatalogLoadedRevision !== workflowCatalogRevision ||
        selectedSpeechWorkflow === undefined
      )) ||
      (visualMode === "registered" && (
        workflowCatalogLoadedRevision !== workflowCatalogRevision ||
        selectedVisualWorkflow === undefined
      ))
    ) {
      setError("tasks.error.workflowUnavailable");
      return;
    }
    setError(undefined);
    let request: PipelineRequestV1;
    try {
      const common = {
        ...(bgm === undefined
          ? {}
          : { bgm: { mode: bgmMode, music: bgm.resource, volume: bgmVolume } }),
        execution: { runninghub_concurrency: concurrency },
        schema_version: 1 as const,
        speech: speechMode === "workflow"
          ? {
              mode: "workflow" as const,
              reference_audio: referenceAudio?.resource,
              selection: workflowSelection(selectedSpeechWorkflow!),
              speed: speechSpeed,
            }
          : {
              mode: "local" as const,
              reference_audio: referenceAudio?.resource,
              speed: speechSpeed,
            },
        template: templateRef(selectedTemplate),
        text,
        ...(title.trim().length === 0 ? {} : { title }),
        video_fps: fps,
        visual: visualMode === "registered"
          ? {
              ...workflowSelection(selectedVisualWorkflow!),
              max_prompt_words: maxPromptWords,
              min_prompt_words: minPromptWords,
            }
          : {
              max_prompt_words: maxPromptWords,
              min_prompt_words: minPromptWords,
            },
      };
      const draft: StandardDraftInputV1 = mode === "generate"
        ? { ...common, mode, n_scenes: nScenes }
        : { ...common, mode, split_mode: splitMode };
      const input = createStandardInput(draft, {
        defaultTemplate: templateRef(selectedTemplate),
      });
      request = pipelineRequestSchema.parse({
        input,
        pipeline_id: "standard",
        pipeline_version: "1.0.0",
        schema_version: 1,
      });
    } catch {
      setError("tasks.error.formValues");
      return;
    }

    const taskId = preparedTaskId;
    const generation = ++startGeneration.current;
    startInFlight.current = true;
    setStarting(true);
    onStarting();
    try {
      const started = await api.task.start(taskId, request);
      if (!mounted.current || generation !== startGeneration.current) {
        void api.task.cancel(started.task_id).catch(() => undefined);
        return;
      }
      setPreparedTaskId(undefined);
      setBgm(undefined);
      setReferenceAudio(undefined);
      onStarted(started.task_id);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        setPreparedTaskId(undefined);
        setBgm(undefined);
        setReferenceAudio(undefined);
        setRecoveryCycle((value) => value + 1);
        onStartFailed();
      }
    } finally {
      if (generation === startGeneration.current) {
        startInFlight.current = false;
        if (mounted.current) {
          setStarting(false);
        }
      }
    }
  };

  const controlsDisabled = active || starting;
  return (
    <form className="quick-create-form" noValidate onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <div className="quick-create-mode-row">
        <div aria-label={t("tasks.modeGroup")} className="segmented-control" role="group">
          {(["generate", "fixed"] as const).map((value) => (
            <button
              aria-pressed={mode === value}
              disabled={controlsDisabled}
              key={value}
              onClick={() => setMode(value)}
              type="button"
            >
              {t(value === "generate" ? "tasks.mode.generate" : "tasks.mode.fixed")}
            </button>
          ))}
        </div>
      </div>

      <div className="quick-create-grid">
        <label className="field-label quick-script-field">
          <span>{t("tasks.script")}</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setText(event.currentTarget.value)}
            rows={6}
            value={text}
          />
        </label>
        <label className="field-label">
          <span>{t("tasks.title")}</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setTitle(event.currentTarget.value)}
            type="text"
            value={title}
          />
        </label>
        {mode === "generate" ? (
          <NumberField disabled={controlsDisabled} label={t("tasks.scenes")} max={100} min={1} onChange={setNScenes} value={nScenes} />
        ) : (
          <label className="field-label">
            <span>{t("tasks.splitMode")}</span>
            <select disabled={controlsDisabled} onChange={(event) => setSplitMode(event.currentTarget.value as typeof splitMode)} value={splitMode}>
              <option value="paragraph">{t("tasks.split.paragraph")}</option>
              <option value="line">{t("tasks.split.line")}</option>
              <option value="sentence">{t("tasks.split.sentence")}</option>
            </select>
          </label>
        )}
        <label className="field-label">
          <span>{t("tasks.template")}</span>
          <select disabled={controlsDisabled || templates.length === 0} onChange={(event) => setSelectionKey(event.currentTarget.value)} value={selectionKey}>
            {templates.map((template) => (
              <option key={templateKey(template)} value={templateKey(template)}>{template.displayName}</option>
            ))}
          </select>
        </label>
        <label className="field-label">
          <span>{t("tasks.speech")}</span>
          <select disabled={controlsDisabled} onChange={(event) => setSpeechMode(event.currentTarget.value as typeof speechMode)} value={speechMode}>
            <option value="local">{t("tasks.speech.local")}</option>
            <option disabled={speechWorkflows.length === 0} value="workflow">
              {t(speechWorkflows.length === 0
                ? "tasks.workflowUnavailable"
                : "tasks.speech.workflow")}
            </option>
          </select>
        </label>
        {speechMode === "workflow" && speechWorkflows.length > 1 ? (
          <WorkflowSelect
            disabled={controlsDisabled}
            entries={speechWorkflows}
            label={t("tasks.speechWorkflow")}
            onChange={setSpeechWorkflowKey}
            value={speechWorkflowKey}
          />
        ) : null}
        <label className="field-label">
          <span>{t("tasks.visual")}</span>
          <select disabled={controlsDisabled} onChange={(event) => setVisualMode(event.currentTarget.value as typeof visualMode)} value={visualMode}>
            <option value="deterministic">{t("tasks.visual.deterministic")}</option>
            <option disabled={visualWorkflows.length === 0} value="registered">
              {t(visualWorkflows.length === 0
                ? "tasks.registeredWorkflowUnavailable"
                : "tasks.registeredWorkflow")}
            </option>
          </select>
        </label>
        {visualMode === "registered" && visualWorkflows.length > 1 ? (
          <WorkflowSelect
            disabled={controlsDisabled}
            entries={visualWorkflows}
            label={t("tasks.visualWorkflow")}
            onChange={setVisualWorkflowKey}
            value={visualWorkflowKey}
          />
        ) : null}
        <div className="field-label audio-field">
          <span>{t("tasks.bgm")}</span>
          <button className="secondary-button" disabled={preparedTaskId === undefined || controlsDisabled} onClick={() => void selectAudio("bgm")} type="button">
            <Music aria-hidden="true" size={16} />
            <span>{t("tasks.selectBgm")}</span>
          </button>
          <output>{bgm?.displayName ?? t("common.none")}</output>
        </div>
        <label className="field-label">
          <span>{t("tasks.bgmMode")}</span>
          <select disabled={controlsDisabled || bgm === undefined} onChange={(event) => setBgmMode(event.currentTarget.value as typeof bgmMode)} value={bgmMode}>
            <option value="loop">{t("tasks.bgm.loop")}</option>
            <option value="truncate">{t("tasks.bgm.truncate")}</option>
          </select>
        </label>
        <label className="field-label range-field">
          <span>{t("tasks.bgmVolume")}</span>
          <input aria-label={t("tasks.bgmVolume")} disabled={controlsDisabled || bgm === undefined} max={1} min={0} onChange={(event) => setBgmVolume(event.currentTarget.valueAsNumber)} step={0.05} type="range" value={bgmVolume} />
          <output>{bgmVolume.toFixed(2)}</output>
        </label>
      </div>

      <details className="advanced-disclosure">
        <summary>{t("common.advanced")}</summary>
        <div className="advanced-grid">
          <label className="field-label range-field">
            <span>{t("tasks.speechSpeed")}</span>
            <input aria-label={t("tasks.speechSpeed")} disabled={controlsDisabled} max={2} min={0.5} onChange={(event) => setSpeechSpeed(event.currentTarget.valueAsNumber)} step={0.1} type="range" value={speechSpeed} />
            <output>{speechSpeed.toFixed(1)}</output>
          </label>
          <div className="field-label audio-field">
            <span>{t("tasks.referenceAudio")}</span>
            <button className="secondary-button" disabled={preparedTaskId === undefined || controlsDisabled} onClick={() => void selectAudio("reference")} type="button">
              <Upload aria-hidden="true" size={16} />
              <span>{t("tasks.selectReferenceAudio")}</span>
            </button>
            <output>{referenceAudio?.displayName ?? t("common.none")}</output>
          </div>
          <NumberField disabled={controlsDisabled} label={t("tasks.minimumPromptWords")} max={10_000} min={0} onChange={setMinPromptWords} value={minPromptWords} />
          <NumberField disabled={controlsDisabled} label={t("tasks.maximumPromptWords")} max={10_000} min={0} onChange={setMaxPromptWords} value={maxPromptWords} />
          <label className="field-label">
            <span>{t("tasks.promptPrefix")}</span>
            <input disabled placeholder={t("tasks.fromTemplate")} readOnly type="text" value="" />
          </label>
          <NumberField disabled={controlsDisabled} label={t("tasks.fps")} max={120} min={1} onChange={setFps} value={fps} />
          <NumberField disabled={controlsDisabled} label={t("tasks.runningHubConcurrency")} max={8} min={1} onChange={setConcurrency} value={concurrency} />
        </div>
      </details>

      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{t(error)}</p>}
        <button className="action-button" disabled={!utilityReady || loading || preparedTaskId === undefined || selectedTemplate === undefined || controlsDisabled} type="submit">
          <Play aria-hidden="true" size={17} />
          <span>{t("common.createVideo")}</span>
        </button>
      </div>
    </form>
  );
}

function NumberField({
  disabled,
  label,
  max,
  min,
  onChange,
  value,
}: {
  readonly disabled: boolean;
  readonly label: string;
  readonly max: number;
  readonly min: number;
  readonly onChange: (value: number) => void;
  readonly value: number;
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  return (
    <label className="field-label">
      <span>{label}</span>
      <input
        disabled={disabled}
        max={max}
        min={min}
        onBlur={() => setDraft(String(value))}
        onChange={(event) => {
          const nextDraft = event.currentTarget.value;
          setDraft(nextDraft);
          const nextValue = event.currentTarget.valueAsNumber;
          if (Number.isFinite(nextValue)) {
            onChange(nextValue);
          }
        }}
        type="number"
        value={draft}
      />
    </label>
  );
}

function WorkflowSelect({
  disabled,
  entries,
  label,
  onChange,
  value,
}: {
  readonly disabled: boolean;
  readonly entries: readonly WorkflowCatalogEntry[];
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}): React.JSX.Element {
  return (
    <label className="field-label">
      <span>{label}</span>
      <select
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
        value={value}
      >
        {entries.map((entry) => (
          <option key={workflowKey(entry)} value={workflowKey(entry)}>
            {entry.descriptor.display_name} ({entry.descriptor.provider_id})
          </option>
        ))}
      </select>
    </label>
  );
}

function workflowOptions(
  entries: readonly WorkflowCatalogEntry[],
  capability: "image" | "speech" | "video",
): readonly WorkflowCatalogEntry[] {
  return entries.filter(
    (entry) =>
      entry.availability === "ready" &&
      entry.descriptor.capabilities.includes(capability),
  );
}

function retainedWorkflowKey(
  current: string,
  entries: readonly WorkflowCatalogEntry[],
): string {
  return entries.some((entry) => workflowKey(entry) === current)
    ? current
    : entries[0] === undefined
      ? ""
      : workflowKey(entries[0]);
}

function workflowKey(entry: WorkflowCatalogEntry): string {
  const { model_id, provider_id, workflow_id } = entry.descriptor;
  return JSON.stringify([provider_id, model_id, workflow_id]);
}

function workflowSelection(entry: WorkflowCatalogEntry): {
  readonly model_id: string;
  readonly provider_id: string;
  readonly workflow_id: string;
} {
  const { model_id, provider_id, workflow_id } = entry.descriptor;
  return { model_id, provider_id, workflow_id };
}

function templateKey(template: TemplateSummary): string {
  return JSON.stringify([template.id, template.version, template.digest]);
}

function templateRef(template: TemplateSummary): TemplateBundleRef {
  return templateBundleRefSchema.parse({
    digest: template.digest,
    id: template.id,
    version: template.version,
  });
}
