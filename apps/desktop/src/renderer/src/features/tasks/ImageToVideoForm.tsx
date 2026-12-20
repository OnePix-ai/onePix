import { isHappyWanSelection, motionMediaKind, type ImageToVideoInputV2, type CapabilitySelection } from "@onepix/application";
import type {
  ImageToVideoCapabilityEntry,
  RendererCapabilityCatalog,
  TaskCreationConfigurationV1,
  TaskCreationDefaultsV1,
} from "@onepix/contracts";
import {
  defaultTaskCreationDraft,
  happyWanDefaults,
  bailianPartnerVideo,
  validPartnerPrompt,
  isDashScopeWan3Selection,
  isHappyWanPrimeSelection,
  isValidVideoSourceCombination,
  videoSourceRolesForSelection,
  videoSourceImportPurpose,
  type ResourceRef,
  type TaskId,
  type TaskCreationDraftV1,
} from "@onepix/domain";
import { MotionMediaControls, type MotionSource } from "./MotionMediaControls.js";
import { Images, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { CapabilityProfileSelect } from
  "../providers/CapabilityProfileSelect.js";
import { providerOptionKey } from "../providers/provider-option.js";
import { createImageToVideoPipelineRequest } from
  "./image-to-video-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import { safeTaskCreationDefaults } from "./task-creation-defaults.js";
import {
  resolveTaskCreationParameters,
  resolveTaskCreationSelection,
  type TaskCreationSelectionSlot,
} from "./task-creation-preset.js";
import type { DirectFileReferenceValue } from "./task-file-reference.js";

type Api = WorkspaceScopedOnePixApi;

export interface ImageToVideoFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly capabilityCatalog: RendererCapabilityCatalog;
  readonly capabilityCatalogLoading: boolean;
  readonly fileReference?: DirectFileReferenceValue;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "motion" }>;
  readonly initialConfiguration?: Extract<TaskCreationConfigurationV1, { readonly kind: "motion" }>;
  readonly onPreparedTaskIdChange?: (taskId: TaskId | undefined) => void;
  readonly onLocalVideoChange?: (enabled: boolean) => void;
  readonly onPlanningDefaultsChange?: (defaults: TaskCreationDefaultsV1 | undefined) => void;
  readonly omittedSelections?: readonly TaskCreationSelectionSlot[];
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision: number;
}

export function ImageToVideoForm({
  active,
  api,
  capabilityCatalog,
  capabilityCatalogLoading,
  fileReference,
  initialConfiguration,
  initialDraft,
  onPlanningDefaultsChange,
  onPreparedTaskIdChange,
  onLocalVideoChange,
  omittedSelections = [],
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  utilityReady,
  workflowCatalogRevision,
}: ImageToVideoFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskCreationDraft("motion");
  const [capabilities, setCapabilities] = useState<
    readonly ImageToVideoCapabilityEntry[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [error, setError] = useState<MessageKey>();
  const [images, setImages] = useState<readonly ResourceRef[]>([]);
  const [sources, setSources] = useState<MotionSource[]>([]);
  const [mediaRole, setMediaRole] = useState<MotionSource["input"]["kind"]>("first_frame");
  const attachedSource = useRef<DirectFileReferenceValue | undefined>(undefined);
  const [parameterOverrides, setParameterOverrides] = useState<ImageToVideoInputV2["parameters"]>({});
  const [loading, setLoading] = useState(true);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [prompt, setPrompt] = useState(draft.prompt);
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [selection, setSelection] = useState<CapabilitySelection>();
  const [starting, setStarting] = useState(false);
  const catalogGeneration = useRef(0);
  const importGeneration = useRef(0);
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);

  const happyWan = selection !== undefined && isHappyWanSelection(selection);
  const wan3 = selection !== undefined && isDashScopeWan3Selection(selection);
  const entry = capabilities.find(item => selection && providerOptionKey(item.selection) === providerOptionKey(selection));
  const roles = entry?.media_roles ?? (happyWan && selection ? videoSourceRolesForSelection(selection) : []);
  const partner = selection && bailianPartnerVideo(selection);
  const ordered = roles.length > 0 || !!partner;
  const localVideo = entry?.local_video_upload === true;
  const localAudio = !wan3 || entry?.local_audio_upload === true;
  useEffect(() => { onLocalVideoChange?.(localVideo); return () => onLocalVideoChange?.(false); }, [localVideo,onLocalVideoChange]);
  const legacyImages = !partner && !happyWan && !wan3 && (!ordered || selection && isValidVideoSourceCombination(selection, ["first_frame"], {}));
  const parameters = useMemo(() => {
    const preset = selection && initialConfiguration ? resolveTaskCreationParameters({
      configured: initialConfiguration.selection, current: selection, parameters: initialConfiguration.parameters,
    }) : undefined;
    return happyWan ? { ...happyWanDefaults, ...preset, ...parameterOverrides } : ordered ? { ...preset, ...parameterOverrides } : preset;
  }, [selection, initialConfiguration, parameterOverrides, happyWan, ordered]);

  const changeSelection = useCallback((next: CapabilitySelection | undefined) => {
    importGeneration.current += 1;
    setSelection(next);
    if (next && (bailianPartnerVideo(next) || isHappyWanSelection(next) || isDashScopeWan3Selection(next) || videoSourceRolesForSelection(next).length &&
        !isValidVideoSourceCombination(next, ["first_frame"], {}))) setImages([]);
    setSources([]);
    setMediaRole("first_frame");
    setParameterOverrides({});
    setError(undefined);
  }, []);
  const planningDefaults = useMemo<TaskCreationDefaultsV1 | undefined>(() => {
    return safeTaskCreationDefaults({
      capability_defaults: {
        ...(selection === undefined ? {} : {
          video: {
            ...(parameters === undefined
              ? {}
              : { parameters }),
            selection,
          },
        }),
      },
      draft: { kind: "motion", prompt },
      schema_version: 1,
    });
  }, [parameters, prompt, selection]);
  useEffect(() => {
    onPlanningDefaultsChange?.(planningDefaults);
  }, [onPlanningDefaultsChange, planningDefaults]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      catalogGeneration.current += 1;
      importGeneration.current += 1;
      prepareGeneration.current += 1;
      startGeneration.current += 1;
      startInFlight.current = false;
    };
  }, []);

  useEffect(() => {
    const generation = ++catalogGeneration.current;
    if (active) {
      setCatalogLoading(false);
      return;
    }
    setCatalogLoading(true);
    void api.providers.i2vCatalog().then(
      (next) => {
        if (!mounted.current || generation !== catalogGeneration.current) return;
        setCapabilities(next);
        setCatalogLoading(false);
      },
      () => {
        if (mounted.current && generation === catalogGeneration.current) {
          setCapabilities([]);
          setCatalogLoading(false);
          setError("tasks.motion.error.capabilityUnavailable");
        }
      },
    );
  }, [active, api, workflowCatalogRevision]);

  const eligibleCatalog = useMemo(() => {
    const supported = new Set(capabilities.map(({ selection: candidate }) =>
      providerOptionKey(candidate)
    ));
    return capabilityCatalog.entries.filter((entry) =>
      entry.capability === "video" && supported.has(providerOptionKey({
        model_id: entry.model_id,
        profile_id: entry.profile_id,
        provider_id: entry.provider_id,
        ...(entry.workflow_id === undefined ? {} : { workflow_id: entry.workflow_id }),
      }))
    );
  }, [capabilities, capabilityCatalog.entries]);

  useEffect(() => {
    const generation = ++prepareGeneration.current;
    importGeneration.current += 1;
    setImages([]);
    setSources([]);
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
          setError("tasks.motion.error.unavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

  useEffect(() => {
    onPreparedTaskIdChange?.(preparedTaskId as TaskId | undefined);
    return () => onPreparedTaskIdChange?.(undefined);
  }, [onPreparedTaskIdChange, preparedTaskId]);

  useEffect(() => {
    if (!fileReference || fileReference.resource.task_id !== preparedTaskId) return;
    if (ordered) {
      if (attachedSource.current === fileReference) return;
      attachedSource.current = fileReference;
      const mediaKind = fileReference.mediaType.split("/")[0];
      const candidates = roles.filter(role => motionMediaKind(role) === mediaKind);
      const kind = candidates.includes(mediaRole) ? mediaRole : candidates[0];
      if (!kind || kind === "file" || kind === "link") { setError("tasks.happywan.invalidMedia"); return; }
      if (mediaKind === "audio" && !localAudio) { setError("tasks.motion.hostedAudioHint"); return; }
      if (mediaKind === "video" && !localVideo) { setError("tasks.motion.hostedVideoHint"); return; }
      setSources(current => [...current, { input:{ kind, resource:fileReference.resource }, label:fileReference.displayName }]);
    } else if (fileReference.mediaType.startsWith("image/")) {
      setImages(current => current.some(({ id }) => id === fileReference.resource.id) ? current : [...current, fileReference.resource].slice(0, 16));
    }
  }, [fileReference, preparedTaskId, ordered, roles, localVideo, localAudio, mediaRole]);

  const selectImages = useCallback(async () => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active || startInFlight.current) return;
    const generation = ++importGeneration.current;
    setError(undefined);
    try {
      const selected = await api.resource.selectImages(taskId);
      if (
        !mounted.current ||
        generation !== importGeneration.current ||
        preparedTaskId !== taskId
      ) {
        return;
      }
      if ("images" in selected) {
        setImages(selected.images.map(({ resource }) => resource));
      }
    } catch {
      if (mounted.current && generation === importGeneration.current) {
        setError("tasks.motion.error.import");
      }
    }
  }, [active, api, preparedTaskId]);

  const importSource = async (kind: MotionSource["input"]["kind"]) => {
    if (kind === "file" || kind === "link" || !preparedTaskId || active || startInFlight.current) return;
    const generation = ++importGeneration.current;
    try {
      const mediaKind = motionMediaKind(kind);
      const purpose = selection && videoSourceImportPurpose(selection, mediaKind);
      const result = await api.resource.select(preparedTaskId, mediaKind, purpose);
      if (mounted.current && generation === importGeneration.current && result.resource) {
        const resource = result.resource;
        const label = result.display_name?.split(/[\\/]/u).pop() || resource.id;
        setSources(current => [...current, { input: { kind, resource }, label }]);
      }
    } catch {
      if (mounted.current && generation === importGeneration.current) setError("tasks.motion.error.import");
    }
  };
  const submit = async (): Promise<void> => {
    if (
      active ||
      startInFlight.current ||
      preparedTaskId === undefined ||
      !utilityReady
    ) {
      return;
    }
    if (selection === undefined) {
      setError("tasks.motion.noCapability");
      return;
    }
    const sendOrdered = ordered && (happyWan || sources.length > 0 || images.length === 0);
    if (!sendOrdered && images.length === 0) {
      setError("tasks.motion.error.required");
      return;
    }
    if (!prompt.trim() && !(partner && validPartnerPrompt(partner, prompt, sources.length)) && (!(happyWan || wan3) || !sources.length)) {
      setError(happyWan || wan3 ? "tasks.happywan.input" : "tasks.motion.error.prompt");
      return;
    }
    let request;
    try {
      request = createImageToVideoPipelineRequest({
        catalog: eligibleCatalog,
        images: sendOrdered ? [] : images,
        ...(sendOrdered ? { media: sources.map(source => source.input) } : {}),
        ...(parameters === undefined
          ? {}
          : { parameters }),
        prompt,
        selection,
      });
    } catch {
      setError(sendOrdered ? "tasks.happywan.invalidMedia" : "tasks.error.formValues");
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
      setImages([]);
      setPreparedTaskId(undefined);
      onStarted(started.task_id);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        setImages([]);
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
  const selectedCount = images.length;
  return (
    <form className="image-to-video-form quick-create-form" noValidate onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <div className="image-to-video-grid">
        {legacyImages && !sources.length && <div className="field-label motion-image-picker">
          <span>{t("tasks.motion.images")}</span>
          <div className="motion-image-picker-row">
            <button
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectImages()}
              type="button"
            >
              <Images aria-hidden="true" size={16} />
              <span>{t("tasks.motion.selectImages")}</span>
            </button>
            {ordered && selectedCount > 0 && <button className="secondary-button" type="button" onClick={() => setImages([])}>{t("common.delete")}</button>}
            <div className="motion-image-summary">
              <output>{selectedCount === 0
                ? t("tasks.motion.none")
                : t(selectedCount === 1
                  ? "tasks.motion.selectedOne"
                  : "tasks.motion.selectedMany", { count: selectedCount })}</output>
              {selectedCount === 0
                ? null
                : <span>{t("tasks.motion.firstOnly")}</span>}
            </div>
          </div>
        </div>}
        <label className="field-label motion-prompt-field">
          <span>{t("tasks.motion.prompt")}</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setPrompt(event.currentTarget.value)}
            rows={5}
            value={prompt}
          />
        </label>
        <CapabilityProfileSelect
          capability="video"
          defaultSelection={resolveTaskCreationSelection({
            configured: initialConfiguration?.selection,
            fallback: capabilityCatalog.defaults.video,
            omittedSelections,
            slot: "motion.video",
          })}
          disabled={catalogLoading || capabilityCatalogLoading || controlsDisabled}
          entries={eligibleCatalog}
          label={t("tasks.motion.capability")}
          onChange={changeSelection}
          value={selection}
        />
      </div>
      {ordered && !images.length && parameters && selection && <MotionMediaControls key={providerOptionKey(selection)} happyWan={happyWan} partner={partner} wan3={wan3} localAudio={localAudio} prime={isHappyWanPrimeSelection(selection)} modelName={selection.model_id === "happywan" ? "HappyWan" : selection.model_id}
        mediaRoles={roles} options={entry?.parameter_options} httpsOnly={selection.provider_id.startsWith("volcengine-")} allowOss={selection.provider_id === "dashscope" || happyWan}
        disabled={controlsDisabled || !preparedTaskId}
        sources={sources} onSources={setSources} parameters={parameters} onParameters={setParameterOverrides}
        localVideo={localVideo} onRole={setMediaRole}
        onImport={role => void importSource(role)} />}
      <p className="quiet-text">{t("creation.directAuthorization")}</p>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{t(error)}</p>}
        <button
          className="action-button"
          disabled={
            !utilityReady ||
            loading ||
            catalogLoading ||
            capabilityCatalogLoading ||
            selection === undefined ||
            preparedTaskId === undefined ||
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
