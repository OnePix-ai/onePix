import type { CapabilitySelection } from "@onepix/application";
import type {
  RendererCapabilityCatalog,
  TaskCreationConfigurationV1,
  TaskCreationDefaultsV1,
} from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  type ResourceRef,
  type TaskId,
  type TaskCreationDraftV1,
} from "@onepix/domain";
import { AudioLines, Image, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { CapabilityProfileSelect } from
  "../providers/CapabilityProfileSelect.js";
import { isProfileScopedVoiceSelection } from "../providers/provider-option.js";
import {
  VoiceSelect,
  useProfileVoiceSelection,
} from "../providers/VoiceSelect.js";
import { createDigitalHumanPipelineRequest } from
  "./digital-human-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import { safeTaskCreationDefaults } from "./task-creation-defaults.js";
import {
  resolveTaskCreationParameters,
  resolveTaskCreationSelection,
  type TaskCreationSelectionSlot,
} from "./task-creation-preset.js";
import type { DirectFileReferenceValue } from "./task-file-reference.js";

type Api = WorkspaceScopedOnePixApi;
type ImageRole = "character" | "product";

export interface DigitalHumanFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly capabilityCatalog: RendererCapabilityCatalog;
  readonly capabilityCatalogLoading: boolean;
  readonly fileReference?: DirectFileReferenceValue;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "avatar" }>;
  readonly initialConfiguration?: Extract<TaskCreationConfigurationV1, { readonly kind: "avatar" }>;
  readonly onPreparedTaskIdChange?: (taskId: TaskId | undefined) => void;
  readonly onPlanningDefaultsChange?: (defaults: TaskCreationDefaultsV1 | undefined) => void;
  readonly omittedSelections?: readonly TaskCreationSelectionSlot[];
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly utilityReady: boolean;
}

export function DigitalHumanForm({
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
}: DigitalHumanFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskCreationDraft("avatar");
  const [character, setCharacter] = useState<ResourceRef>();
  const [error, setError] = useState<MessageKey>();
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"custom" | "product">(draft.mode);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [presenterSelection, setPresenterSelection] =
    useState<CapabilitySelection>();
  const [product, setProduct] = useState<ResourceRef>();
  const [productName, setProductName] = useState(draft.product_name);
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [referenceAudio, setReferenceAudio] = useState<ResourceRef>();
  const [script, setScript] = useState(draft.script);
  const [speechSpeed, setSpeechSpeed] = useState(draft.speech_speed);
  const [speechSelection, setSpeechSelection] =
    useState<CapabilitySelection>();
  const [starting, setStarting] = useState(false);
  const [textSelection, setTextSelection] = useState<CapabilitySelection>();
  const [userDirection, setUserDirection] = useState(draft.user_direction);
  const [videoSelection, setVideoSelection] = useState<CapabilitySelection>();
  const appliedFileReference = useRef<DirectFileReferenceValue | undefined>(undefined);
  const importGeneration = useRef({ audio: 0, character: 0, product: 0 });
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const voice = useProfileVoiceSelection(
    api.providers,
    speechSelection,
    isProfileScopedVoiceSelection(capabilityCatalog.entries, speechSelection),
    initialConfiguration?.speech.voice_id ?? (initialDraft === undefined ? draft.voice_id : undefined),
    initialConfiguration?.speech.selection,
  );

  const planningDefaults = useMemo<TaskCreationDefaultsV1 | undefined>(() => {
    const presenterParameters = presenterSelection === undefined ||
        initialConfiguration?.presenter === undefined
      ? undefined
      : resolveTaskCreationParameters({
        configured: initialConfiguration.presenter.selection,
        current: presenterSelection,
        parameters: initialConfiguration.presenter.parameters,
      });
    const videoParameters = videoSelection === undefined ||
        initialConfiguration === undefined
      ? undefined
      : resolveTaskCreationParameters({
        configured: initialConfiguration.video.selection,
        current: videoSelection,
        parameters: initialConfiguration.video.parameters,
      });
    return safeTaskCreationDefaults({
      capability_defaults: {
        ...(mode !== "product" || presenterSelection === undefined ? {} : {
          presenter: {
            ...(presenterParameters === undefined
              ? {}
              : { parameters: presenterParameters }),
            selection: presenterSelection,
          },
        }),
        ...(speechSelection === undefined ? {} : {
          speech: { selection: speechSelection },
        }),
        ...(textSelection === undefined ? {} : {
          text: { selection: textSelection },
        }),
        ...(videoSelection === undefined ? {} : {
          video: {
            ...(videoParameters === undefined ? {} : { parameters: videoParameters }),
            selection: videoSelection,
          },
        }),
      },
      draft: {
        kind: "avatar",
        mode,
        product_name: productName,
        script,
        speech_speed: speechSpeed,
        user_direction: userDirection,
        voice_id: voice.voiceId ?? "",
      },
      schema_version: 1,
      ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
    });
  }, [
    initialConfiguration,
    mode,
    presenterSelection,
    productName,
    script,
    speechSelection,
    speechSpeed,
    textSelection,
    userDirection,
    videoSelection,
    voice.voiceId,
  ]);
  useEffect(() => {
    onPlanningDefaultsChange?.(planningDefaults);
  }, [onPlanningDefaultsChange, planningDefaults]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      prepareGeneration.current += 1;
      startGeneration.current += 1;
      importGeneration.current.audio += 1;
      importGeneration.current.character += 1;
      importGeneration.current.product += 1;
      startInFlight.current = false;
    };
  }, []);

  useEffect(() => {
    const generation = ++prepareGeneration.current;
    importGeneration.current.audio += 1;
    importGeneration.current.character += 1;
    importGeneration.current.product += 1;
    setCharacter(undefined);
    setProduct(undefined);
    setReferenceAudio(undefined);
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
          setError("tasks.avatar.error.unavailable");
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
      appliedFileReference.current === fileReference
    ) return;
    appliedFileReference.current = fileReference;
    if (fileReference.mediaType.startsWith("audio/")) {
      setReferenceAudio(fileReference.resource);
    } else if (fileReference.mediaType.startsWith("image/")) {
      if (character === undefined) setCharacter(fileReference.resource);
      else setProduct(fileReference.resource);
    }
  }, [character, fileReference, preparedTaskId]);

  const selectImage = useCallback(async (role: ImageRole) => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active) return;
    const generation = ++importGeneration.current[role];
    setError(undefined);
    try {
      const selected = await api.resource.select(taskId, "image");
      if (
        !mounted.current ||
        generation !== importGeneration.current[role] ||
        preparedTaskId !== taskId ||
        selected.resource === undefined
      ) {
        return;
      }
      if (role === "character") setCharacter(selected.resource);
      else setProduct(selected.resource);
    } catch {
      if (mounted.current && generation === importGeneration.current[role]) {
        setError("tasks.avatar.error.imageImport");
      }
    }
  }, [active, api, preparedTaskId]);

  const selectReferenceAudio = useCallback(async () => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active) return;
    const generation = ++importGeneration.current.audio;
    setError(undefined);
    try {
      const selected = await api.resource.select(taskId, "audio");
      if (
        !mounted.current ||
        generation !== importGeneration.current.audio ||
        preparedTaskId !== taskId
      ) {
        return;
      }
      if (selected.resource !== undefined) setReferenceAudio(selected.resource);
    } catch {
      if (mounted.current && generation === importGeneration.current.audio) {
        setError("tasks.avatar.error.audioImport");
      }
    }
  }, [active, api, preparedTaskId]);

  const submit = async (): Promise<void> => {
    if (
      active ||
      startInFlight.current ||
      preparedTaskId === undefined ||
      !utilityReady
    ) {
      return;
    }
    if (character === undefined) {
      setError("tasks.avatar.error.character");
      return;
    }
    if (mode === "product" && product === undefined) {
      setError("tasks.avatar.error.product");
      return;
    }
    if (
      speechSelection === undefined ||
      voice.blocking ||
      textSelection === undefined ||
      videoSelection === undefined
    ) {
      setError("tasks.error.workflowUnavailable");
      return;
    }
    let request;
    try {
      const reusableVideoParameters = initialConfiguration === undefined
        ? undefined
        : resolveTaskCreationParameters({
          configured: initialConfiguration.video.selection,
          current: videoSelection,
          parameters: initialConfiguration.video.parameters,
        });
      const commonDraft = {
        catalog: capabilityCatalog.entries,
        character,
        product,
        productName,
        referenceAudio,
        script,
        speech: speechSelection.workflow_id === undefined
          ? {
              mode: "direct" as const,
              selection: speechSelection,
              speed: speechSpeed,
              ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
            }
          : {
              mode: "workflow" as const,
              selection: speechSelection,
              speed: speechSpeed,
              ...(voice.voiceId === undefined ? {} : { voice_id: voice.voiceId }),
            },
        textSelection,
        userDirection,
        videoSelection,
        ...(reusableVideoParameters === undefined
          ? {}
          : { videoParameters: reusableVideoParameters }),
        voiceAuthority: voice.authority,
      };
      if (mode === "product") {
        if (presenterSelection === undefined) {
          setError("tasks.error.workflowUnavailable");
          return;
        }
        const reusablePresenterParameters = initialConfiguration?.presenter === undefined
          ? undefined
          : resolveTaskCreationParameters({
            configured: initialConfiguration.presenter.selection,
            current: presenterSelection,
            parameters: initialConfiguration.presenter.parameters,
          });
        request = createDigitalHumanPipelineRequest({
          ...commonDraft,
          mode,
          presenterSelection,
          ...(reusablePresenterParameters === undefined
            ? {}
            : { presenterParameters: reusablePresenterParameters }),
        });
      } else {
        request = createDigitalHumanPipelineRequest({ ...commonDraft, mode });
      }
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
      setCharacter(undefined);
      setProduct(undefined);
      setReferenceAudio(undefined);
      setPreparedTaskId(undefined);
      onStarted(started.task_id);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        setCharacter(undefined);
        setProduct(undefined);
        setReferenceAudio(undefined);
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
    <form className="digital-human-form quick-create-form" noValidate onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <div className="quick-create-mode-row">
        <div aria-label={t("tasks.avatar.modeGroup")} className="segmented-control" role="group">
          {(["product", "custom"] as const).map((value) => (
            <button
              aria-pressed={mode === value}
              disabled={controlsDisabled}
              key={value}
              onClick={() => setMode(value)}
              type="button"
            >
              {t(value === "product"
                ? "tasks.avatar.mode.product"
                : "tasks.avatar.mode.custom")}
            </button>
          ))}
        </div>
      </div>
      <div className="digital-human-grid">
        <RolePicker
          disabled={preparedTaskId === undefined || controlsDisabled}
          label={t("tasks.avatar.character")}
          onSelect={() => void selectImage("character")}
          selectLabel={t("tasks.avatar.selectCharacter")}
          selected={character !== undefined}
        />
        {mode === "product" ? (
          <RolePicker
            disabled={preparedTaskId === undefined || controlsDisabled}
            label={t("tasks.avatar.product")}
            onSelect={() => void selectImage("product")}
            selectLabel={t("tasks.avatar.selectProduct")}
            selected={product !== undefined}
          />
        ) : null}
        {mode === "product" ? (
          <label className="field-label">
            <span>{t("tasks.avatar.productName")}</span>
            <input
              disabled={controlsDisabled}
              onChange={(event) => setProductName(event.currentTarget.value)}
              type="text"
              value={productName}
            />
          </label>
        ) : null}
        <label className="field-label digital-human-narration">
          <span>{t("tasks.avatar.narration")}</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setScript(event.currentTarget.value)}
            rows={5}
            value={script}
          />
        </label>
        <CapabilityProfileSelect
          capability="text"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.text_selection,
            fallback: capabilityCatalog.defaults.text,
            omittedSelections,
            slot: "avatar.text",
          })}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={`${t("tasks.avatar.narration")} provider`}
          onChange={setTextSelection}
          value={textSelection}
        />
        {mode === "product" ? (
          <CapabilityProfileSelect
            capability="image"
            defaultSelection={resolveTaskCreationSelection({
              configured: initialConfiguration?.presenter?.selection,
              fallback: capabilityCatalog.defaults.image,
              omittedSelections,
              slot: "avatar.presenter",
            })}
            disabled={controlsDisabled || capabilityCatalogLoading}
            entries={capabilityCatalog.entries}
            label={`${t("tasks.avatar.character")} provider`}
            onChange={setPresenterSelection}
            value={presenterSelection}
          />
        ) : null}
        <CapabilityProfileSelect
          capability="video"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.video.selection,
            fallback: capabilityCatalog.defaults.video,
            omittedSelections,
            slot: "avatar.video",
          })}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={t("tasks.avatar.videoProvider")}
          onChange={setVideoSelection}
          value={videoSelection}
        />
        <CapabilityProfileSelect
          capability="speech"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.speech.selection,
            fallback: capabilityCatalog.defaults.speech,
            omittedSelections,
            slot: "avatar.speech",
          })}
          disabled={controlsDisabled || capabilityCatalogLoading}
          entries={capabilityCatalog.entries}
          label={t("tasks.speech")}
          onChange={setSpeechSelection}
          value={speechSelection}
        />
        <VoiceSelect
          disabled={controlsDisabled}
          errorLabel={t("providers.voiceCatalogUnavailable")}
          label={t("tasks.avatar.voice")}
          loadingLabel={t("common.loading")}
          staleLabel={t("providers.voiceCatalogStale")}
          state={voice}
        />
        <label className="field-label range-field">
          <span>{t("tasks.speechSpeed")}</span>
          <input
            aria-label={t("tasks.speechSpeed")}
            disabled={controlsDisabled}
            max={2}
            min={0.5}
            onChange={(event) => setSpeechSpeed(event.currentTarget.valueAsNumber)}
            step={0.1}
            type="range"
            value={speechSpeed}
          />
          <output>{speechSpeed.toFixed(1)}</output>
        </label>
        <label className="field-label digital-human-direction">
          <span>{t("tasks.avatar.direction")}</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setUserDirection(event.currentTarget.value)}
            type="text"
            value={userDirection}
          />
        </label>
        <div className="field-label audio-field">
          <span>{t("tasks.referenceAudio")}</span>
          <button
            className="secondary-button"
            disabled={preparedTaskId === undefined || controlsDisabled}
            onClick={() => void selectReferenceAudio()}
            type="button"
          >
            <AudioLines aria-hidden="true" size={16} />
            <span>{t("tasks.selectReferenceAudio")}</span>
          </button>
          <output>{t(referenceAudio === undefined ? "common.none" : "common.selected")}</output>
        </div>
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
            (mode === "product" && presenterSelection === undefined) ||
            speechSelection === undefined ||
            voice.blocking ||
            textSelection === undefined ||
            videoSelection === undefined ||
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

function RolePicker({
  disabled,
  label,
  onSelect,
  selectLabel,
  selected,
}: {
  readonly disabled: boolean;
  readonly label: string;
  readonly onSelect: () => void;
  readonly selectLabel: string;
  readonly selected: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="field-label role-picker">
      <span>{label}</span>
      <div className="role-picker-row">
        <button
          className="secondary-button"
          disabled={disabled}
          onClick={onSelect}
          type="button"
        >
          <Image aria-hidden="true" size={16} />
          <span>{selectLabel}</span>
        </button>
        <output>{t(selected ? "common.selected" : "common.none")}</output>
      </div>
    </div>
  );
}
