import type { ActionTransferCapabilityEntry } from "@onepix/contracts";
import type { ResourceRef } from "@onepix/domain";
import { Image, Play, Video } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { createActionTransferPipelineRequest } from
  "./action-transfer-request.js";

type Api = Window["onePix"];

export interface ActionTransferFormProps {
  readonly active: boolean;
  readonly api: Api;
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
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  utilityReady,
  workflowCatalogRevision,
}: ActionTransferFormProps): React.JSX.Element {
  const [capabilities, setCapabilities] = useState<
    readonly ActionTransferCapabilityEntry[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [characterImage, setCharacterImage] = useState<ResourceRef>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [referenceVideo, setReferenceVideo] = useState<ResourceRef>();
  const [selectedCapabilityKey, setSelectedCapabilityKey] = useState("");
  const [starting, setStarting] = useState(false);
  const catalogGeneration = useRef(0);
  const characterImportGeneration = useRef(0);
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const referenceImportGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);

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
        setSelectedCapabilityKey(next[0] === undefined
          ? ""
          : capabilityKey(next[0]));
        setCatalogLoading(false);
      },
      () => {
        if (mounted.current && generation === catalogGeneration.current) {
          setCapabilities([]);
          setSelectedCapabilityKey("");
          setCatalogLoading(false);
          setError("Action Transfer capability is unavailable");
        }
      },
    );
  }, [active, api, workflowCatalogRevision]);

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
          setError("Action Transfer is unavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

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
        setError("Character image could not be imported");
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
        setError("Reference video could not be imported");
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
    const capability = capabilities.find(
      (candidate) => capabilityKey(candidate) === selectedCapabilityKey,
    );
    if (capability === undefined) {
      setError("No Action Transfer capability available");
      return;
    }
    if (characterImage === undefined) {
      setError("Select a character image");
      return;
    }
    if (referenceVideo === undefined) {
      setError("Select a reference video");
      return;
    }
    if (prompt.trim().length === 0) {
      setError("Enter an action prompt");
      return;
    }

    let request;
    try {
      request = createActionTransferPipelineRequest({
        characterImage,
        prompt,
        referenceVideo,
        selection: capability.selection,
      });
    } catch {
      setError("Check the form values");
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
          <span>Character image</span>
          <div className="transfer-picker-row">
            <button
              aria-label="Select character image"
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectCharacterImage()}
              title="Select character image"
              type="button"
            >
              <Image aria-hidden="true" size={16} />
              <span>Select image</span>
            </button>
            <output>{characterImage === undefined ? "Not selected" : "Selected"}</output>
          </div>
        </div>
        <div className="field-label transfer-picker">
          <span>Reference video</span>
          <div className="transfer-picker-row">
            <button
              aria-label="Select reference video"
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectReferenceVideo()}
              title="Select reference video"
              type="button"
            >
              <Video aria-hidden="true" size={16} />
              <span>Select video</span>
            </button>
            <output>{referenceVideo === undefined ? "Not selected" : "Selected"}</output>
          </div>
        </div>
        <label className="field-label transfer-prompt-field">
          <span>Action prompt</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setPrompt(event.currentTarget.value)}
            rows={5}
            value={prompt}
          />
        </label>
        <label className="field-label transfer-capability-field">
          <span>Action Transfer capability</span>
          <select
            disabled={catalogLoading || capabilities.length === 0 || controlsDisabled}
            onChange={(event) => setSelectedCapabilityKey(event.currentTarget.value)}
            value={selectedCapabilityKey}
          >
            {capabilities.length === 0 ? (
              <option disabled value="">No Action Transfer capability available</option>
            ) : capabilities.map((capability) => (
              <option key={capabilityKey(capability)} value={capabilityKey(capability)}>
                {capability.display_name}
              </option>
            ))}
          </select>
        </label>
        <p className="transfer-duration-note">
          Whole seconds from the reference video, up to 30 seconds.
        </p>
      </div>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{error}</p>}
        <button
          className="action-button"
          disabled={
            !utilityReady ||
            loading ||
            catalogLoading ||
            capabilities.length === 0 ||
            preparedTaskId === undefined ||
            controlsDisabled
          }
          type="submit"
        >
          <Play aria-hidden="true" size={17} />
          <span>Create video</span>
        </button>
      </div>
    </form>
  );
}

function capabilityKey(capability: ActionTransferCapabilityEntry): string {
  return JSON.stringify([
    capability.selection.provider_id,
    capability.selection.model_id,
    capability.selection.workflow_id ?? null,
  ]);
}
