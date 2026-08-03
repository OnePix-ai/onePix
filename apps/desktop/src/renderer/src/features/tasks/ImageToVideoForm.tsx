import type { ImageToVideoCapabilityEntry } from "@onepix/contracts";
import type { ResourceRef } from "@onepix/domain";
import { Images, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { createImageToVideoPipelineRequest } from
  "./image-to-video-request.js";

type Api = Window["onePix"];

export interface ImageToVideoFormProps {
  readonly active: boolean;
  readonly api: Api;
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
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  utilityReady,
  workflowCatalogRevision,
}: ImageToVideoFormProps): React.JSX.Element {
  const [capabilities, setCapabilities] = useState<
    readonly ImageToVideoCapabilityEntry[]
  >([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [images, setImages] = useState<readonly ResourceRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [prompt, setPrompt] = useState("");
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [selectedCapabilityKey, setSelectedCapabilityKey] = useState("");
  const [starting, setStarting] = useState(false);
  const catalogGeneration = useRef(0);
  const importGeneration = useRef(0);
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);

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
          setError("Motion capability is unavailable");
        }
      },
    );
  }, [active, api, workflowCatalogRevision]);

  useEffect(() => {
    const generation = ++prepareGeneration.current;
    importGeneration.current += 1;
    setImages([]);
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
          setError("Motion is unavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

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
        setError("Images could not be imported");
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
      setError("No Image-to-Video capability available");
      return;
    }
    if (images.length === 0) {
      setError("Select at least one image");
      return;
    }
    if (prompt.trim().length === 0) {
      setError("Enter a motion prompt");
      return;
    }
    let request;
    try {
      request = createImageToVideoPipelineRequest({
        images,
        prompt,
        selection: capability.selection,
      });
    } catch {
      setError("Check the form values");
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
        <div className="field-label motion-image-picker">
          <span>Source images</span>
          <div className="motion-image-picker-row">
            <button
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectImages()}
              type="button"
            >
              <Images aria-hidden="true" size={16} />
              <span>Select images</span>
            </button>
            <div className="motion-image-summary">
              <output>{selectedCount === 0
                ? "No images selected"
                : `${String(selectedCount)} ${selectedCount === 1 ? "image" : "images"} selected`}</output>
              {selectedCount === 0
                ? null
                : <span>First image will be used</span>}
            </div>
          </div>
        </div>
        <label className="field-label motion-prompt-field">
          <span>Motion prompt</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setPrompt(event.currentTarget.value)}
            rows={5}
            value={prompt}
          />
        </label>
        <label className="field-label motion-capability-field">
          <span>Image-to-Video capability</span>
          <select
            disabled={catalogLoading || capabilities.length === 0 || controlsDisabled}
            onChange={(event) => setSelectedCapabilityKey(event.currentTarget.value)}
            value={selectedCapabilityKey}
          >
            {capabilities.length === 0 ? (
              <option disabled value="">No Image-to-Video capability available</option>
            ) : capabilities.map((capability) => (
              <option key={capabilityKey(capability)} value={capabilityKey(capability)}>
                {capability.display_name}
              </option>
            ))}
          </select>
        </label>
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

function capabilityKey(capability: ImageToVideoCapabilityEntry): string {
  return JSON.stringify([
    capability.selection.provider_id,
    capability.selection.model_id,
    capability.selection.workflow_id ?? null,
  ]);
}
