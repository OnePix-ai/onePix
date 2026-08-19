import type { DesktopBatchCreateInputV1 } from "@onepix/contracts";
import {
  defaultTaskTemplateDraft,
  type TaskTemplateDraftV1,
} from "@onepix/domain";
import { Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import {
  createBatchInput,
  type BatchCreateDraft,
} from "./batch-create-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";

type Api = WorkspaceScopedOnePixApi;
type WorkflowCatalogEntry = Awaited<
  ReturnType<Api["providers"]["workflowCatalog"]>
>[number];

export interface BatchCreateFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly initialDraft?: Extract<TaskTemplateDraftV1, { readonly kind: "batch" }>;
  readonly onStartFailed: (input: DesktopBatchCreateInputV1) => void;
  readonly onStarted: (
    batchId: string,
    input: DesktopBatchCreateInputV1,
  ) => void;
  readonly onStarting: (input: DesktopBatchCreateInputV1) => void;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision: number;
}

export function BatchCreateForm({
  active,
  api,
  initialDraft,
  onStartFailed,
  onStarted,
  onStarting,
  utilityReady,
  workflowCatalogRevision,
}: BatchCreateFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskTemplateDraft("batch");
  const [error, setError] = useState<MessageKey>();
  const [maxPromptWords, setMaxPromptWords] = useState(draft.max_prompt_words);
  const [minPromptWords, setMinPromptWords] = useState(draft.min_prompt_words);
  const [narrationMaxWords, setNarrationMaxWords] = useState(
    draft.narration_max_words,
  );
  const [narrationMinWords, setNarrationMinWords] = useState(
    draft.narration_min_words,
  );
  const [nScenes, setNScenes] = useState(draft.n_scenes);
  const [starting, setStarting] = useState(false);
  const [text, setText] = useState(draft.topics);
  const [titlePrefix, setTitlePrefix] = useState(draft.title_prefix);
  const [visualMode, setVisualMode] = useState<"deterministic" | "registered">(
    "deterministic",
  );
  const [visualWorkflowKey, setVisualWorkflowKey] = useState("");
  const [workflowCatalog, setWorkflowCatalog] = useState<
    readonly WorkflowCatalogEntry[]
  >([]);
  const [workflowCatalogLoadedRevision, setWorkflowCatalogLoadedRevision] =
    useState<number>();
  const mounted = useRef(false);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const workflowGeneration = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      startGeneration.current += 1;
      workflowGeneration.current += 1;
      startInFlight.current = false;
    };
  }, []);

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
        setWorkflowCatalog(entries);
        setWorkflowCatalogLoadedRevision(workflowCatalogRevision);
      },
      () => {
        if (!mounted.current || generation !== workflowGeneration.current) return;
        setWorkflowCatalog([]);
        setWorkflowCatalogLoadedRevision(undefined);
        setVisualWorkflowKey("");
      },
    );
  }, [active, api, utilityReady, workflowCatalogRevision]);

  const visualWorkflows = useMemo(
    () => workflowCatalog.filter((entry) =>
      entry.availability === "ready" &&
      (entry.descriptor.capabilities.includes("image") ||
        entry.descriptor.capabilities.includes("video"))
    ),
    [workflowCatalog],
  );

  useEffect(() => {
    setVisualWorkflowKey((current) => retainedWorkflowKey(current, visualWorkflows));
    if (visualWorkflows.length === 0) setVisualMode("deterministic");
  }, [visualWorkflows]);

  const selectedVisualWorkflow = visualWorkflows.find(
    (entry) => workflowKey(entry) === visualWorkflowKey,
  );
  const controlsDisabled = active || starting;

  const submit = async (): Promise<void> => {
    if (active || startInFlight.current || !utilityReady) return;
    if (
      visualMode === "registered" &&
      (workflowCatalogLoadedRevision !== workflowCatalogRevision ||
        selectedVisualWorkflow === undefined)
    ) {
      setError("tasks.error.workflowUnavailable");
      return;
    }

    let input: DesktopBatchCreateInputV1;
    try {
      const visual: BatchCreateDraft["visual"] = visualMode === "registered"
        ? {
            ...workflowSelection(selectedVisualWorkflow!),
            max_prompt_words: maxPromptWords,
            min_prompt_words: minPromptWords,
          }
        : {
            max_prompt_words: maxPromptWords,
            min_prompt_words: minPromptWords,
          };
      input = createBatchInput({
        narrationMaxWords,
        narrationMinWords,
        nScenes,
        text,
        titlePrefix,
        visual,
      });
    } catch {
      setError("tasks.batch.error.values");
      return;
    }

    setError(undefined);
    const generation = ++startGeneration.current;
    startInFlight.current = true;
    setStarting(true);
    onStarting(input);
    try {
      const started = await api.batch.start(input);
      if (!mounted.current || generation !== startGeneration.current) {
        void api.batch.cancel(started.batch_id).catch(() => undefined);
        return;
      }
      onStarted(started.batch_id, input);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        onStartFailed(input);
      }
    } finally {
      if (generation === startGeneration.current) {
        startInFlight.current = false;
        if (mounted.current) setStarting(false);
      }
    }
  };

  return (
    <form
      className="batch-create-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="batch-create-grid">
        <label className="field-label batch-topics-field">
          <span>{t("tasks.batch.topics")}</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setText(event.currentTarget.value)}
            rows={6}
            value={text}
          />
        </label>
        <label className="field-label">
          <span>{t("tasks.batch.titlePrefix")}</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setTitlePrefix(event.currentTarget.value)}
            type="text"
            value={titlePrefix}
          />
        </label>
        <NumberField disabled={controlsDisabled} label={t("tasks.scenes")} max={100} min={1} onChange={setNScenes} value={nScenes} />
        <NumberField disabled={controlsDisabled} label={t("tasks.batch.narrationMinimumWords")} max={10_000} min={0} onChange={setNarrationMinWords} value={narrationMinWords} />
        <NumberField disabled={controlsDisabled} label={t("tasks.batch.narrationMaximumWords")} max={10_000} min={0} onChange={setNarrationMaxWords} value={narrationMaxWords} />
        <label className="field-label">
          <span>{t("tasks.visual")}</span>
          <select
            disabled={controlsDisabled}
            onChange={(event) => setVisualMode(event.currentTarget.value as typeof visualMode)}
            value={visualMode}
          >
            <option value="deterministic">{t("tasks.visual.deterministic")}</option>
            <option disabled={visualWorkflows.length === 0} value="registered">
              {t(visualWorkflows.length === 0
                ? "tasks.registeredWorkflowUnavailable"
                : "tasks.registeredWorkflow")}
            </option>
          </select>
        </label>
        {visualMode === "registered" ? (
          <WorkflowSelect
            disabled={controlsDisabled}
            entries={visualWorkflows}
            label={t("tasks.visualWorkflow")}
            onChange={setVisualWorkflowKey}
            value={visualWorkflowKey}
          />
        ) : null}
      </div>

      <details className="advanced-disclosure">
        <summary>{t("common.advanced")}</summary>
        <div className="advanced-grid">
          <NumberField disabled={controlsDisabled} label={t("tasks.minimumPromptWords")} max={10_000} min={0} onChange={setMinPromptWords} value={minPromptWords} />
          <NumberField disabled={controlsDisabled} label={t("tasks.maximumPromptWords")} max={10_000} min={0} onChange={setMaxPromptWords} value={maxPromptWords} />
        </div>
      </details>

      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{t(error)}</p>}
        <button className="action-button" disabled={!utilityReady || controlsDisabled} type="submit">
          <Play aria-hidden="true" size={17} />
          <span>{t("tasks.batch.create")}</span>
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
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="field-label">
      <span>{label}</span>
      <input
        disabled={disabled}
        max={max}
        min={min}
        onBlur={() => setDraft(String(value))}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          const next = event.currentTarget.valueAsNumber;
          if (Number.isFinite(next)) onChange(next);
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
        disabled={disabled || entries.length === 0}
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
