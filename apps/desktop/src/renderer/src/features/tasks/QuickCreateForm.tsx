import {
  selectStandardDefaultTemplate,
  pipelineRecipeAvailable,
  type CapabilitySelection,
  type DraftSpeechInput,
  type StandardDraftInputV2,
} from "@onepix/application";
import type {
  RendererCapabilityCatalog,
  TaskCreationConfigurationV1,
  TaskCreationDefaultsV1,
  TemplateSummary,
} from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  templateBundleRefSchema,
  type PipelineRequestV1,
  type ResourceRef,
  type TaskId,
  type TaskCreationDraftV1,
  type TemplateBundleRef,
} from "@onepix/domain";
import { Music, Play, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import {
  defaultTemplateParameterValues,
  matchesTemplateBundle,
  matchesTemplateEntry,
  type TemplateEntryRequest,
} from "../templates/template-entry.js";
import { CapabilityProfileSelect } from
  "../providers/CapabilityProfileSelect.js";
import {
  isProfileScopedVoiceSelection,
  resolveSpeechSpeedForSelection,
  speechSpeedPolicyForSelection,
} from "../providers/provider-option.js";
import {
  VoiceSelect,
  useProfileVoiceSelection,
} from "../providers/VoiceSelect.js";
import { createQuickCreatePipelineRequest } from "./quick-create-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import { safeTaskCreationDefaults } from "./task-creation-defaults.js";
import {
  resolveTaskCreationSelection,
  type TaskCreationSelectionSlot,
} from "./task-creation-preset.js";
import type { DirectFileReferenceValue } from "./task-file-reference.js";

type Api = WorkspaceScopedOnePixApi;

interface SelectedAudio {
  readonly displayName: string;
  readonly resource: ResourceRef;
}

export interface QuickCreateFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly capabilityCatalog: RendererCapabilityCatalog;
  readonly capabilityCatalogLoading: boolean;
  readonly fileReference?: DirectFileReferenceValue;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "script" }>;
  readonly initialConfiguration?: Extract<TaskCreationConfigurationV1, { readonly kind: "script" }>;
  readonly onPreparedTaskIdChange?: (taskId: TaskId | undefined) => void;
  readonly onPlanningDefaultsChange?: (defaults: TaskCreationDefaultsV1 | undefined) => void;
  readonly omittedSelections?: readonly TaskCreationSelectionSlot[];
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly templateEntry?: TemplateEntryRequest;
  readonly utilityReady: boolean;
}

export function QuickCreateForm({
  active,
  api,
  capabilityCatalog,
  capabilityCatalogLoading,
  fileReference,
  initialConfiguration,
  initialDraft,
  onPreparedTaskIdChange,
  onPlanningDefaultsChange,
  omittedSelections = [],
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  templateEntry,
  utilityReady,
}: QuickCreateFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskCreationDraft("script");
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
  const [speechSelection, setSpeechSelection] =
    useState<CapabilitySelection>();
  const [narrationEnabled, setNarrationEnabled] = useState(draft.narration_enabled ?? initialConfiguration?.speech !== null);
  const [visualKind, setVisualKind] = useState<"image" | "video" | "graphic">(draft.visual_kind ?? "image");
  const [speechSpeed, setSpeechSpeed] = useState(draft.speech_speed);
  const [splitMode, setSplitMode] = useState<"line" | "paragraph" | "sentence">(
    draft.split_mode,
  );
  const [starting, setStarting] = useState(false);
  const [templates, setTemplates] = useState<readonly TemplateSummary[]>([]);
  const [text, setText] = useState(draft.text);
  const [textSelection, setTextSelection] = useState<CapabilitySelection>();
  const [title, setTitle] = useState(draft.title);
  const [visualSelection, setVisualSelection] =
    useState<CapabilitySelection>();
  const importGeneration = useRef({ bgm: 0, reference: 0 });
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const selectionKeyRef = useRef("");
  const templateGeneration = useRef(0);

  const updateTemplateSelection = useCallback((
    key: string,
    _candidates: readonly TemplateSummary[],
  ): void => {
    selectionKeyRef.current = key;
    setSelectionKey(key);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      prepareGeneration.current += 1;
      startGeneration.current += 1;
      templateGeneration.current += 1;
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
        const configuredTemplate = initialConfiguration?.template;
        const requested = configuredTemplate === undefined
          ? templateEntry === undefined
            ? undefined
            : visible.find((template) => matchesTemplateEntry(template, templateEntry))
          : visible.find((template) =>
            template.id === configuredTemplate.id &&
            template.version === configuredTemplate.version &&
            template.digest === configuredTemplate.digest
        );
        setTemplates(visible);
        if (
          requested === undefined &&
          (initialConfiguration?.template !== undefined || templateEntry !== undefined)
        ) {
          updateTemplateSelection("", visible);
          setError("tasks.error.sourceStyleUnavailable");
          return;
        }
        const current = selectionKeyRef.current;
        updateTemplateSelection(
          requested === undefined
            ? visible.some((template) => templateKey(template) === current)
              ? current
              : ""
            : templateKey(requested),
          visible,
        );
      },
      () => {
        if (mounted.current && generation === templateGeneration.current) {
          setTemplates([]);
          setError("tasks.error.templatesUnavailable");
        }
      },
    );
  }, [api, initialConfiguration, templateEntry, updateTemplateSelection]);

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
  const selectedTemplate = useMemo(
    () => templates.find((template) => templateKey(template) === selectionKey),
    [selectionKey, templates],
  );
  const effectiveTemplate = selectedTemplate ?? selectStandardDefaultTemplate(templates);
  useEffect(() => {
    if (templateEntry === undefined) return;
    const requested = templates.find((template) =>
      matchesTemplateEntry(template, templateEntry)
    );
    if (requested !== undefined) {
      updateTemplateSelection(templateKey(requested), templates);
    }
  }, [templateEntry, templates, updateTemplateSelection]);
  const visualCapability = visualKind === "graphic" ? undefined : visualKind;
  const visualMode = visualCapability === undefined
    ? "deterministic" as const
    : "registered" as const;
  const voice = useProfileVoiceSelection(
    api.providers,
    speechSelection,
    isProfileScopedVoiceSelection(capabilityCatalog.entries, speechSelection),
    initialConfiguration?.speech?.voice_id,
    initialConfiguration?.speech?.selection,
  );
  const speechSpeedPolicy = speechSpeedPolicyForSelection(
    capabilityCatalog.entries,
    speechSelection,
  );
  const effectiveSpeechSpeed = resolveSpeechSpeedForSelection(
    capabilityCatalog.entries,
    speechSelection,
    speechSpeed,
  ) ?? speechSpeed;
  const speechSpeedFixed = speechSpeedPolicy !== undefined &&
    speechSpeedPolicy.minimum === speechSpeedPolicy.maximum;
  const selectedTemplateParameters = useMemo(() => selectedTemplate === undefined
    ? undefined
    : templateEntry !== undefined && matchesTemplateEntry(selectedTemplate, templateEntry)
    ? templateEntry.parameters
    : initialConfiguration !== undefined &&
        initialConfiguration.template !== undefined && matchesTemplateBundle(selectedTemplate, initialConfiguration.template)
    ? initialConfiguration.template_params
    : defaultTemplateParameterValues(selectedTemplate), [
      initialConfiguration,
      selectedTemplate,
      templateEntry,
    ]);
  const planningDefaults = useMemo<TaskCreationDefaultsV1 | undefined>(() =>
    safeTaskCreationDefaults({
      capability_defaults: {
        ...(speechSelection === undefined ? {} : {
          speech: { selection: speechSelection },
        }),
        ...(textSelection === undefined ? {} : {
          text: { selection: textSelection },
        }),
        ...(visualSelection === undefined ? {} : {
          visual: { selection: visualSelection },
        }),
      },
      draft: {
        bgm_mode: bgmMode,
        bgm_volume: bgmVolume,
        concurrency,
        fps,
        kind: "script",
        max_prompt_words: maxPromptWords,
        min_prompt_words: minPromptWords,
        mode,
        n_scenes: nScenes,
        narration_enabled: narrationEnabled,
        visual_kind: visualKind,
        speech_speed: effectiveSpeechSpeed,
        split_mode: splitMode,
        text,
        title,
      },
      ...(selectedTemplate === undefined || selectedTemplateParameters === undefined
        ? {}
        : {
          render_style: {
            parameters: selectedTemplateParameters,
            template: templateRef(selectedTemplate),
          },
        }),
      schema_version: 1,
      ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
    }), [
      bgmMode,
      bgmVolume,
      concurrency,
      fps,
      maxPromptWords,
      minPromptWords,
      mode,
      nScenes,
      narrationEnabled,
      visualKind,      selectedTemplate,
      selectedTemplateParameters,
      speechSelection,
      effectiveSpeechSpeed,
      splitMode,
      text,
      textSelection,
      title,
      visualSelection,
      voice.voiceId,
    ]);
  useEffect(() => {
    onPlanningDefaultsChange?.(planningDefaults);
  }, [onPlanningDefaultsChange, planningDefaults]);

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
      effectiveTemplate === undefined ||
      !utilityReady
    ) {
      return;
    }
    if (text.trim().length === 0) {
      setError("tasks.error.enterScript");
      return;
    }
    if (
      textSelection === undefined ||
      (narrationEnabled && (speechSelection === undefined || voice.blocking)) ||
      (visualMode === "registered" && visualSelection === undefined)
    ) {
      setError("tasks.error.workflowUnavailable");
      return;
    }
    if (selectedTemplate && !pipelineRecipeAvailable(selectedTemplate)) { setError("tasks.error.recipeUnavailable"); return; }
    setError(undefined);
    let request: PipelineRequestV1;
    try {
      const common = {
        ...(bgm === undefined
          ? {}
          : { bgm: { mode: bgmMode, music: bgm.resource, volume: bgmVolume } }),
        execution: { runninghub_concurrency: concurrency },
        schema_version: 2 as const,
        authoring: { schema_version: 1 as const, narration: narrationEnabled, visual_kind: visualKind },
        speech: narrationEnabled ? speechDraft(
          speechSelection!,
          effectiveSpeechSpeed,
          referenceAudio?.resource,
          voice.voiceId,
        ) : null,
        ...(selectedTemplate ? { template: templateRef(selectedTemplate) } : {}),
        template_params: selectedTemplate !== undefined && templateEntry !== undefined &&
            matchesTemplateEntry(selectedTemplate, templateEntry)
          ? templateEntry.parameters
          : selectedTemplate !== undefined && initialConfiguration !== undefined &&
              initialConfiguration.template !== undefined && matchesTemplateBundle(selectedTemplate, initialConfiguration.template)
          ? initialConfiguration.template_params
          : undefined,
        text,
        text_selection: textSelection,
        ...(title.trim().length === 0 ? {} : { title }),
        video_fps: fps,
        visual: visualMode === "registered"
          ? {
              ...visualSelection!,
              max_prompt_words: maxPromptWords,
              min_prompt_words: minPromptWords,
            }
          : {
              mode: "none" as const,
              max_prompt_words: maxPromptWords,
              min_prompt_words: minPromptWords,
            },
      };
      const draft: StandardDraftInputV2 = mode === "generate"
        ? { ...common, mode, n_scenes: nScenes }
        : { ...common, mode, split_mode: splitMode };
      request = createQuickCreatePipelineRequest(draft, {
        catalog: capabilityCatalog.entries,
        defaultTemplate: templateRef(effectiveTemplate),
        voiceAuthority: voice.authority,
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
          <select disabled={controlsDisabled || templates.length === 0} onChange={(event) => {
            updateTemplateSelection(event.currentTarget.value, templates);
            if (error === "tasks.error.sourceStyleUnavailable") setError(undefined);
          }} value={selectionKey}>
            <option value="">—</option>
            {templates.map((template) => (
              <option disabled={!pipelineRecipeAvailable(template)} key={templateKey(template)} value={templateKey(template)}>{template.displayName}{pipelineRecipeAvailable(template) ? "" : ` (${t("tasks.recipeUnavailable")})`}</option>
            ))}
          </select>
        </label>
        <CapabilityProfileSelect
          capability="text"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.text_selection,
            fallback: capabilityCatalog.defaults.text,
            omittedSelections,
            slot: "script.text",
          })}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={`${t("tasks.script")} provider`}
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
            slot: "script.speech",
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
        <label className="field-label creation-short-field">
          <span>{t("tasks.visual")}</span>
          <select disabled={controlsDisabled} onChange={event => setVisualKind(event.currentTarget.value as "image" | "video" | "graphic")} value={visualKind}>
            <option value="image">{t("tasks.visual.image")}</option>
            <option value="video">{t("tasks.visual.video")}</option>
            <option value="graphic">{t("tasks.visual.deterministic")}</option>
          </select>
        </label>
        {visualMode === "registered" && visualCapability !== undefined ? (
          <CapabilityProfileSelect
            capability={visualCapability}
            defaultSelection={resolveTaskCreationSelection({
              configured: initialConfiguration?.visual.mode === "provider"
                ? initialConfiguration.visual.selection
                : undefined,
              fallback: capabilityCatalog.defaults[visualCapability],
              omittedSelections,
              slot: "script.visual",
            })}
            disabled={controlsDisabled || capabilityCatalogLoading}
            entries={capabilityCatalog.entries}
            label={t("tasks.visualWorkflow")}
            onChange={setVisualSelection}
            value={visualSelection}
          />
        ) : null}
        <div className="field-label audio-field">
          <span>{t("tasks.bgm")}</span>
          <button className="secondary-button" disabled={preparedTaskId === undefined || controlsDisabled} onClick={() => void selectAudio("bgm")} type="button">
            <Music aria-hidden="true" size={16} />
            <span>{t("tasks.selectBgm")}</span>
          </button>
          <output title={bgm?.displayName}>{bgm?.displayName ?? t("common.none")}</output>
        </div>
        <label className="field-label creation-short-field">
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
            <input aria-label={t("tasks.speechSpeed")} disabled={controlsDisabled || speechSpeedFixed} max={speechSpeedPolicy?.maximum ?? 2} min={speechSpeedPolicy?.minimum ?? 0.5} onChange={(event) => setSpeechSpeed(event.currentTarget.valueAsNumber)} step={0.1} type="range" value={effectiveSpeechSpeed} />
            <output>{effectiveSpeechSpeed.toFixed(1)}</output>
          </label>
          <div className="field-label audio-field">
            <span>{t("tasks.referenceAudio")}</span>
            <button className="secondary-button" disabled={preparedTaskId === undefined || controlsDisabled} onClick={() => void selectAudio("reference")} type="button">
              <Upload aria-hidden="true" size={16} />
              <span>{t("tasks.selectReferenceAudio")}</span>
            </button>
            <output title={referenceAudio?.displayName}>{referenceAudio?.displayName ?? t("common.none")}</output>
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

      <p className="quiet-text">{t("creation.directAuthorization")}</p>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{t(error)}</p>}
        <button className="action-button" disabled={!utilityReady || capabilityCatalogLoading || loading || preparedTaskId === undefined || effectiveTemplate === undefined || textSelection === undefined || (narrationEnabled && (speechSelection === undefined || voice.blocking)) || (visualMode === "registered" && visualSelection === undefined) || controlsDisabled} type="submit">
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

function speechDraft(
  selection: CapabilitySelection,
  speed: number,
  referenceAudio: ResourceRef | undefined,
  voiceId: string | undefined,
): DraftSpeechInput {
  const common = {
    reference_audio: referenceAudio,
    selection,
    speed,
    ...(voiceId === undefined ? {} : { voice_id: voiceId }),
  };
  return selection.workflow_id === undefined
    ? { ...common, mode: "direct" }
    : { ...common, mode: "workflow" };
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
