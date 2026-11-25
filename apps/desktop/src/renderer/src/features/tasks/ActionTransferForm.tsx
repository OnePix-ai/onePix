import type { CapabilitySelection } from "@onepix/application";
import type {
  ActionTransferCapabilityEntry,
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
import { Image, Play, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import type { MessageKey } from "../../localization/core.js";
import { CapabilityProfileSelect } from
  "../providers/CapabilityProfileSelect.js";
import { providerOptionKey } from "../providers/provider-option.js";
import { createActionTransferPipelineRequest } from
  "./action-transfer-request.js";
import type { WorkspaceScopedOnePixApi } from "./task-creation-api.js";
import { safeTaskCreationDefaults } from "./task-creation-defaults.js";
import {
  resolveTaskCreationParameters,
  resolveTaskCreationSelection,
  type TaskCreationSelectionSlot,
} from "./task-creation-preset.js";
import type { DirectFileReferenceValue } from "./task-file-reference.js";

type Api = WorkspaceScopedOnePixApi;

export interface ActionTransferFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly capabilityCatalog: RendererCapabilityCatalog;
  readonly capabilityCatalogLoading: boolean;
  readonly fileReference?: DirectFileReferenceValue;
  readonly initialDraft?: Extract<TaskCreationDraftV1, { readonly kind: "transfer" }>;
  readonly initialConfiguration?: Extract<TaskCreationConfigurationV1, { readonly kind: "transfer" }>;
  readonly onPreparedTaskIdChange?: (taskId: TaskId | undefined) => void;
  readonly onPlanningDefaultsChange?: (defaults: TaskCreationDefaultsV1 | undefined) => void;
  readonly omittedSelections?: readonly TaskCreationSelectionSlot[];
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly utilityReady: boolean;
  readonly workflowCatalogRevision: number;
}

export function ActionTransferForm({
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
  workflowCatalogRevision,
}: ActionTransferFormProps): React.JSX.Element {
  const { t } = useI18n();
  const draft = initialDraft ?? defaultTaskCreationDraft("transfer");
  const [capabilities, setCapabilities] = useState<
    readonly ActionTransferCapabilityEntry[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [characterImage, setCharacterImage] = useState<ResourceRef>();
  const [error, setError] = useState<MessageKey>();
  const [loading, setLoading] = useState(true);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [prompt, setPrompt] = useState(draft.prompt);
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [referenceVideo, setReferenceVideo] = useState<ResourceRef>();
  const [selection, setSelection] = useState<CapabilitySelection>();
  const [starting, setStarting] = useState(false);
  const catalogGeneration = useRef(0);
  const characterImportGeneration = useRef(0);
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const referenceImportGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);

  const planningDefaults = useMemo<TaskCreationDefaultsV1 | undefined>(() => {
    const reusableParameters = selection === undefined ||
        initialConfiguration === undefined
      ? undefined
      : resolveTaskCreationParameters({
        configured: initialConfiguration.selection,
        current: selection,
        parameters: initialConfiguration.parameters,
      });
    return safeTaskCreationDefaults({
      capability_defaults: {
        ...(selection === undefined ? {} : {
          video: {
            ...(reusableParameters === undefined
              ? {}
              : { parameters: reusableParameters }),
            selection,
          },
        }),
      },
      draft: { kind: "transfer", prompt },
      schema_version: 1,
    });
  }, [initialConfiguration, prompt, selection]);
  useEffect(() => {
    onPlanningDefaultsChange?.(planningDefaults);
  }, [onPlanningDefaultsChange, planningDefaults]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      catalogGeneration.current += 1;
      characterImportGeneration.current += 1;
      prepareGeneration.current += 1;
      referenceImportGeneration.current += 1;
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
    void api.providers.actionTransferCatalog().then(
      (next) => {
        if (!mounted.current || generation !== catalogGeneration.current) return;
        setCapabilities(next);
        setCatalogLoading(false);
      },
      () => {
        if (mounted.current && generation === catalogGeneration.current) {
          setCapabilities([]);
          setCatalogLoading(false);
          setError("tasks.transfer.error.capabilityUnavailable");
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
    characterImportGeneration.current += 1;
    referenceImportGeneration.current += 1;
    setCharacterImage(undefined);
    setLoading(true);
    setPreparedTaskId(undefined);
    setReferenceVideo(undefined);
    void api.task.prepare().then(
      (prepared) => {
        if (!mounted.current || generation !== prepareGeneration.current) return;
        setPreparedTaskId(prepared.task_id);
        setLoading(false);
      },
      () => {
        if (mounted.current && generation === prepareGeneration.current) {
          setLoading(false);
          setError("tasks.transfer.error.unavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

  useEffect(() => {
    onPreparedTaskIdChange?.(preparedTaskId as TaskId | undefined);
    return () => onPreparedTaskIdChange?.(undefined);
  }, [onPreparedTaskIdChange, preparedTaskId]);

  useEffect(() => {
    if (fileReference === undefined || fileReference.resource.task_id !== preparedTaskId) return;
    if (fileReference.mediaType.startsWith("image/")) {
      setCharacterImage(fileReference.resource);
    } else if (fileReference.mediaType.startsWith("video/")) {
      setReferenceVideo(fileReference.resource);
    }
  }, [fileReference, preparedTaskId]);

  const selectCharacterImage = useCallback(async () => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active || startInFlight.current) return;
    const generation = ++characterImportGeneration.current;
    setError(undefined);
    try {
      const selected = await api.resource.select(taskId, "image");
      if (
        !mounted.current ||
        generation !== characterImportGeneration.current ||
        preparedTaskId !== taskId
      ) {
        return;
      }
      if ("resource" in selected) setCharacterImage(selected.resource);
    } catch {
      if (mounted.current && generation === characterImportGeneration.current) {
        setError("tasks.transfer.error.imageImport");
      }
    }
  }, [active, api, preparedTaskId]);

  const selectReferenceVideo = useCallback(async () => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active || startInFlight.current) return;
    const generation = ++referenceImportGeneration.current;
    setError(undefined);
    try {
      const selected = await api.resource.select(taskId, "video");
      if (
        !mounted.current ||
        generation !== referenceImportGeneration.current ||
        preparedTaskId !== taskId
      ) {
        return;
      }
      if ("resource" in selected) setReferenceVideo(selected.resource);
    } catch {
      if (mounted.current && generation === referenceImportGeneration.current) {
        setError("tasks.transfer.error.videoImport");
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
    if (selection === undefined) {
      setError("tasks.transfer.noCapability");
      return;
    }
    if (characterImage === undefined) {
      setError("tasks.transfer.error.character");
      return;
    }
    if (referenceVideo === undefined) {
      setError("tasks.transfer.error.video");
      return;
    }
    if (prompt.trim().length === 0) {
      setError("tasks.transfer.error.prompt");
      return;
    }

    let request;
    try {
      const reusableParameters = initialConfiguration === undefined
        ? undefined
        : resolveTaskCreationParameters({
          configured: initialConfiguration.selection,
          current: selection,
          parameters: initialConfiguration.parameters,
        });
      request = createActionTransferPipelineRequest({
        catalog: eligibleCatalog,
        characterImage,
        ...(reusableParameters === undefined
          ? {}
          : { parameters: reusableParameters }),
        prompt,
        referenceVideo,
        selection,
      });
    } catch {
      setError("tasks.error.formValues");
      return;
    }

    const taskId = preparedTaskId;
    const generation = ++startGeneration.current;
    characterImportGeneration.current += 1;
    referenceImportGeneration.current += 1;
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
      setCharacterImage(undefined);
      setPreparedTaskId(undefined);
      setReferenceVideo(undefined);
      onStarted(started.task_id);
    } catch {
      if (mounted.current && generation === startGeneration.current) {
        setCharacterImage(undefined);
        setPreparedTaskId(undefined);
        setReferenceVideo(undefined);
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
    <form className="action-transfer-form quick-create-form" noValidate onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <div className="action-transfer-grid">
        <div className="field-label transfer-picker">
          <span>{t("tasks.transfer.characterImage")}</span>
          <div className="transfer-picker-row">
            <button
              aria-label={t("tasks.transfer.selectCharacterImage")}
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectCharacterImage()}
              title={t("tasks.transfer.selectCharacterImage")}
              type="button"
            >
              <Image aria-hidden="true" size={16} />
              <span>{t("tasks.transfer.selectImage")}</span>
            </button>
            <output>{t(characterImage === undefined
              ? "common.notSelected"
              : "common.selected")}</output>
          </div>
        </div>
        <div className="field-label transfer-picker">
          <span>{t("tasks.transfer.referenceVideo")}</span>
          <div className="transfer-picker-row">
            <button
              aria-label={t("tasks.transfer.selectReferenceVideo")}
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectReferenceVideo()}
              title={t("tasks.transfer.selectReferenceVideo")}
              type="button"
            >
              <Video aria-hidden="true" size={16} />
              <span>{t("tasks.transfer.selectVideo")}</span>
            </button>
            <output>{t(referenceVideo === undefined
              ? "common.notSelected"
              : "common.selected")}</output>
          </div>
        </div>
        <label className="field-label transfer-prompt-field">
          <span>{t("tasks.transfer.prompt")}</span>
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
            slot: "transfer.video",
          })}
          disabled={catalogLoading || capabilityCatalogLoading || controlsDisabled}
          entries={eligibleCatalog}
          label={t("tasks.transfer.capability")}
          onChange={setSelection}
          value={selection}
        />
        <p className="transfer-duration-note">
          {t("tasks.transfer.durationNote")}
        </p>
      </div>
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
