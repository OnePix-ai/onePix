import type {
  AssetBasedAssetInputV2,
  CapabilitySelection,
} from "@onepix/application";
import type {
  RendererCapabilityCatalog,
  TaskCreationDefaultsV1,
  TaskCreationConfigurationV1,
  TemplateSummary,
} from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  supportsQwenVisionVideo,
  templateBundleRefSchema,
  type TaskId,
  type TaskCreationDraftV1,
} from "@onepix/domain";
import { FileImage, Film, Images, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { matchesTemplateBundle } from "../templates/template-entry.js";
import { defaultTemplateParameterValues } from
  "../templates/template-entry.js";
import { CapabilityProfileSelect } from
  "../providers/CapabilityProfileSelect.js";
import { isProfileScopedVoiceSelection } from "../providers/provider-option.js";
import {
  VoiceSelect,
  useProfileVoiceSelection,
} from "../providers/VoiceSelect.js";
import {
  assetCreateTemplateId,
  createAssetPipelineRequest,
} from "./asset-create-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import { safeTaskCreationDefaults } from "./task-creation-defaults.js";
import {
  resolveTaskCreationSelection,
  type TaskCreationSelectionSlot,
} from "./task-creation-preset.js";
import type { DirectFileReferenceValue } from "./task-file-reference.js";

type Api = WorkspaceScopedOnePixApi;

export interface AssetCreateFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly capabilityCatalog: RendererCapabilityCatalog;
  readonly capabilityCatalogLoading: boolean;
  readonly fileReference?: DirectFileReferenceValue;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "assets" }>;
  readonly initialConfiguration?: Extract<TaskCreationConfigurationV1, { readonly kind: "assets" }>;
  readonly onPreparedTaskIdChange?: (taskId: TaskId | undefined) => void;
  readonly onPlanningDefaultsChange?: (defaults: TaskCreationDefaultsV1 | undefined) => void;
  readonly omittedSelections?: readonly TaskCreationSelectionSlot[];
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly utilityReady: boolean;
}

export function AssetCreateForm({
  active,
  api,
  capabilityCatalog,
  capabilityCatalogLoading,
  fileReference,
  initialConfiguration,
  initialDraft,
  onPlanningDefaultsChange,
  onPreparedTaskIdChange,
  omittedSelections = [],
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  utilityReady,
}: AssetCreateFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskCreationDraft("assets");
  const [analysisSelection, setAnalysisSelection] =
    useState<CapabilitySelection>();
  const [assets, setAssets] = useState<readonly AssetBasedAssetInputV2[]>([]);
  const [concurrency, setConcurrency] = useState(draft.concurrency);
  const [error, setError] = useState<MessageKey>();
  const [intent, setIntent] = useState(draft.intent);
  const [loading, setLoading] = useState(true);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [starting, setStarting] = useState(false);
  const [speechSelection, setSpeechSelection] =
    useState<CapabilitySelection>();
  const [narrationEnabled, setNarrationEnabled] = useState(draft.narration_enabled ?? initialConfiguration?.speech !== null);
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(
    draft.target_duration_seconds,
  );
  const [template, setTemplate] = useState<TemplateSummary>();
  const [textSelection, setTextSelection] = useState<CapabilitySelection>();
  const [title, setTitle] = useState(draft.title);
  const importGeneration = useRef(0);
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const templateGeneration = useRef(0);
  const voice = useProfileVoiceSelection(
    api.providers,
    speechSelection,
    isProfileScopedVoiceSelection(capabilityCatalog.entries, speechSelection),
    initialConfiguration?.speech?.voice_id,
    initialConfiguration?.speech?.selection,
  );

  const planningDefaults = useMemo<TaskCreationDefaultsV1 | undefined>(() => {
    const matchingConfiguration = template !== undefined &&
        initialConfiguration !== undefined &&
        matchesTemplateBundle(template, initialConfiguration.template)
      ? initialConfiguration
      : undefined;
    const templateParameters = template === undefined
      ? undefined
      : matchingConfiguration?.template_params ??
        defaultTemplateParameterValues(template);
    return safeTaskCreationDefaults({
      capability_defaults: {
        ...(analysisSelection === undefined ? {} : {
          analysis: { selection: analysisSelection },
        }),
        ...(matchingConfiguration?.animation.mode !== "provider" ? {} : {
          animation: {
            parameters: matchingConfiguration.animation.parameters,
            selection: matchingConfiguration.animation.selection,
          },
        }),
        ...(speechSelection === undefined ? {} : {
          speech: { selection: speechSelection },
        }),
        ...(textSelection === undefined ? {} : {
          text: { selection: textSelection },
        }),
      },
      draft: {
        concurrency,
        intent,
        kind: "assets",
        narration_enabled: narrationEnabled,
        target_duration_seconds: targetDurationSeconds,
        title,
      },
      ...(template === undefined || templateParameters === undefined ? {} : {
        render_style: {
          parameters: templateParameters,
          template: templateBundleRefSchema.parse({
            digest: template.digest,
            id: template.id,
            version: template.version,
          }),
        },
      }),
      schema_version: 1,
      ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
    });
  }, [
    analysisSelection,
    concurrency,
    initialConfiguration,
    intent,
    narrationEnabled,
    speechSelection,
    targetDurationSeconds,
    template,
    textSelection,
    title,
    voice.voiceId,
  ]);
  useEffect(() => {
    onPlanningDefaultsChange?.(planningDefaults);
  }, [onPlanningDefaultsChange, planningDefaults]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      importGeneration.current += 1;
      prepareGeneration.current += 1;
      startGeneration.current += 1;
      templateGeneration.current += 1;
      startInFlight.current = false;
    };
  }, []);

  useEffect(() => {
    const generation = ++templateGeneration.current;
    void api.templates.list().then(
      (candidates) => {
        if (!mounted.current || generation !== templateGeneration.current) return;
        const selected = initialConfiguration === undefined
          ? candidates.find(({ id }) => id === assetCreateTemplateId)
          : candidates.find((candidate) =>
            candidate.id === assetCreateTemplateId &&
            matchesTemplateBundle(candidate, initialConfiguration.template)
          );
        setTemplate(selected);
        if (selected === undefined) {
          setError(initialConfiguration === undefined
            ? "tasks.assets.error.unavailable"
            : "tasks.assets.error.sourceStyleUnavailable");
        }
      },
      () => {
        if (mounted.current && generation === templateGeneration.current) {
          setTemplate(undefined);
          setError("tasks.assets.error.unavailable");
        }
      },
    );
  }, [api, initialConfiguration]);

  useEffect(() => {
    const generation = ++prepareGeneration.current;
    importGeneration.current += 1;
    setAssets([]);
    setLoading(true);
    setPreparedTaskId(undefined);
    void api.task.prepare().then(
      (prepared) => {
        if (!mounted.current || generation !== prepareGeneration.current) return;
        setPreparedTaskId(prepared.task_id);
        setLoading(false);
      },
      () => {
        if (mounted.current && generation === prepareGeneration.current) {
          setLoading(false);
          setError("tasks.assets.error.unavailable");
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
      fileReference === undefined ||
      fileReference.resource.task_id !== preparedTaskId ||
      (!fileReference.mediaType.startsWith("image/") &&
        !fileReference.mediaType.startsWith("video/"))
    ) return;
    const next = {
      display_name: fileReference.displayName,
      kind: fileReference.mediaType.startsWith("image/") ? "image" as const : "video" as const,
      resource: fileReference.resource,
    };
    setAssets((current) => current.some(({ resource }) => resource.id === next.resource.id)
      ? current
      : [...current, next].slice(0, 16));
  }, [fileReference, preparedTaskId]);

  const selectAssets = useCallback(async () => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active) return;
    const generation = ++importGeneration.current;
    setError(undefined);
    try {
      const selected = await api.resource.selectAssets(taskId, ...(analysisSelection && supportsQwenVisionVideo(analysisSelection) ? [analysisSelection] as const : []));
      if (
        !mounted.current ||
        generation !== importGeneration.current ||
        preparedTaskId !== taskId
      ) {
        return;
      }
      if ("assets" in selected) setAssets(selected.assets);
    } catch {
      if (mounted.current && generation === importGeneration.current) {
        setError("tasks.assets.error.import");
      }
    }
  }, [active, analysisSelection, api, preparedTaskId]);

  const submit = async (): Promise<void> => {
    if (
      active ||
      startInFlight.current ||
      preparedTaskId === undefined ||
      template === undefined ||
      !utilityReady
    ) {
      return;
    }
    if (assets.length === 0) {
      setError("tasks.assets.error.required");
      return;
    }
    if (
      analysisSelection === undefined ||
      (narrationEnabled && (speechSelection === undefined || voice.blocking)) ||
      textSelection === undefined
    ) {
      setError("tasks.error.workflowUnavailable");
      return;
    }
    let request;
    try {
      request = createAssetPipelineRequest({
        analysisSelection,
        assets,
        catalog: capabilityCatalog.entries,
        concurrency,
        intent,
        narrationEnabled,
        speech: !narrationEnabled ? null : speechSelection!.workflow_id === undefined
          ? {
              mode: "direct",
              selection: speechSelection!,
              speed: initialConfiguration?.speech?.speed,
              ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
            }
          : {
              mode: "workflow",
              selection: speechSelection!,
              speed: initialConfiguration?.speech?.speed,
              ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
            },
        targetDurationSeconds,
        template,
        ...(initialConfiguration === undefined ||
            !matchesTemplateBundle(template, initialConfiguration.template)
          ? {}
          : {
            animation: initialConfiguration.animation,
            templateParams: initialConfiguration.template_params,
          }),
        textSelection,
        title,
        voiceAuthority: voice.authority,
      });
    } catch {
      setError("tasks.error.formValues");
      return;
    }

    const taskId = preparedTaskId;
    const generation = ++startGeneration.current;
    startInFlight.current = true;
    setError(undefined);
    setStarting(true);
    onStarting();
    try {
      const started = await api.task.start(taskId, request);
      if (!mounted.current || generation !== startGeneration.current) {
        void api.task.cancel(started.task_id).catch(() => undefined);
        return;
      }
      setAssets([]);
      setPreparedTaskId(undefined);
      onStarted(started.task_id);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        setAssets([]);
        setPreparedTaskId(undefined);
        setRecoveryCycle((value) => value + 1);
        onStartFailed();
      }
    } finally {
      if (generation === startGeneration.current) {
        startInFlight.current = false;
        if (mounted.current) setStarting(false);
      }
    }
  };

  const controlsDisabled = active || starting;
  return (
    <form className="asset-create-form quick-create-form" noValidate onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <div className="asset-create-grid">
        <div className="asset-picker field-label">
          <span>{t("tasks.assets.label")}</span>
          <div className="asset-picker-row">
            <button
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectAssets()}
              type="button"
            >
              <Images aria-hidden="true" size={16} />
              <span>{t("tasks.assets.select")}</span>
            </button>
            <output>{assets.length === 0
              ? t("common.none")
              : t("tasks.assets.selectedCount", { count: assets.length })}</output>
          </div>
          {assets.length === 0 ? null : (
            <ul aria-label={t("tasks.assets.selectedList")} className="asset-list">
              {assets.map((asset) => (
                <li key={asset.resource.id}>
                  {asset.kind === "image"
                    ? <FileImage aria-hidden="true" size={16} />
                    : <Film aria-hidden="true" size={16} />}
                  <span>{asset.display_name}</span>
                  <span className="asset-kind">{t(asset.kind === "image"
                    ? "tasks.assets.kind.image"
                    : "tasks.assets.kind.video")}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <label className="asset-intent-field field-label">
          <span>{t("tasks.assets.direction")}</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setIntent(event.currentTarget.value)}
            rows={5}
            value={intent}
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
        <NumberField
          disabled={controlsDisabled}
          label={t("tasks.assets.duration")}
          max={120}
          min={15}
          onChange={setTargetDurationSeconds}
          value={targetDurationSeconds}
        />
        <NumberField
          disabled={controlsDisabled}
          label={t("tasks.runningHubConcurrency")}
          max={8}
          min={1}
          onChange={setConcurrency}
          value={concurrency}
        />
        <CapabilityProfileSelect
          capability="vision"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.analysis_selection,
            fallback: capabilityCatalog.defaults.vision,
            omittedSelections,
            slot: "assets.analysis",
          })}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={`${t("tasks.assets.label")} analysis provider`}
          onChange={setAnalysisSelection}
          value={analysisSelection}
        />
        <CapabilityProfileSelect
          capability="text"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.text_selection,
            fallback: capabilityCatalog.defaults.text,
            omittedSelections,
            slot: "assets.text",
          })}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={`${t("tasks.assets.direction")} provider`}
          onChange={setTextSelection}
          value={textSelection}
        />
        <label className="field-label creation-checkbox-field"><span>{t("tasks.narrationEnabled")}</span><span className="creation-checkbox-control"><input type="checkbox" checked={narrationEnabled} disabled={controlsDisabled} onChange={event => setNarrationEnabled(event.currentTarget.checked)} /></span></label>
        <CapabilityProfileSelect
          capability="speech"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.speech?.selection,
            fallback: capabilityCatalog.defaults.speech,
            omittedSelections,
            slot: "assets.speech",
          })}
          disabled={!narrationEnabled || controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={t("tasks.speech")}
          onChange={setSpeechSelection}
          value={speechSelection}
        />
        <VoiceSelect
          disabled={!narrationEnabled || controlsDisabled}
          errorLabel={t("providers.voiceCatalogUnavailable")}
          label={t("tasks.avatar.voice")}
          loadingLabel={t("common.loading")}
          staleLabel={t("providers.voiceCatalogStale")}
          state={voice}
        />
      </div>
      <p className="quiet-text">{t("creation.directAuthorization")}</p>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{t(error)}</p>}
        <button
          className="action-button"
          disabled={
            !utilityReady ||
            capabilityCatalogLoading ||
            loading ||
            preparedTaskId === undefined ||
            template === undefined ||
            analysisSelection === undefined ||
            (narrationEnabled && (speechSelection === undefined || voice.blocking)) ||
            textSelection === undefined ||
            controlsDisabled
          }
          type="submit"
        >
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
          if (Number.isFinite(event.currentTarget.valueAsNumber)) {
            onChange(event.currentTarget.valueAsNumber);
          }
        }}
        type="number"
        value={draft}
      />
    </label>
  );
}
