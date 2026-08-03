import type { ResourceRef } from "@onepix/domain";
import { AudioLines, Image, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { createDigitalHumanPipelineRequest } from
  "./digital-human-request.js";

type Api = Window["onePix"];
type ImageRole = "character" | "product";

export interface DigitalHumanFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly utilityReady: boolean;
}

export function DigitalHumanForm({
  active,
  api,
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  utilityReady,
}: DigitalHumanFormProps): React.JSX.Element {
  const [character, setCharacter] = useState<ResourceRef>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"custom" | "product">("product");
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [product, setProduct] = useState<ResourceRef>();
  const [productName, setProductName] = useState("");
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [referenceAudio, setReferenceAudio] = useState<ResourceRef>();
  const [script, setScript] = useState("");
  const [speechSpeed, setSpeechSpeed] = useState(1.2);
  const [starting, setStarting] = useState(false);
  const [userDirection, setUserDirection] = useState("");
  const [voiceId, setVoiceId] = useState("zh-CN-YunjianNeural");
  const importGeneration = useRef({ audio: 0, character: 0, product: 0 });
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);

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
          setError("Avatar is unavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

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
        setError("Image could not be imported");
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
        setError("Reference audio could not be imported");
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
      setError("Select a character");
      return;
    }
    if (mode === "product" && product === undefined) {
      setError("Select a product");
      return;
    }
    let request;
    try {
      request = createDigitalHumanPipelineRequest({
        character,
        mode,
        product,
        productName,
        referenceAudio,
        script,
        speechSpeed,
        userDirection,
        voiceId,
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
        <div aria-label="Avatar mode" className="segmented-control" role="group">
          {(["product", "custom"] as const).map((value) => (
            <button
              aria-pressed={mode === value}
              disabled={controlsDisabled}
              key={value}
              onClick={() => setMode(value)}
              type="button"
            >
              {value === "product" ? "Product" : "Custom"}
            </button>
          ))}
        </div>
      </div>
      <div className="digital-human-grid">
        <RolePicker
          disabled={preparedTaskId === undefined || controlsDisabled}
          label="Character"
          onSelect={() => void selectImage("character")}
          selected={character !== undefined}
        />
        {mode === "product" ? (
          <RolePicker
            disabled={preparedTaskId === undefined || controlsDisabled}
            label="Product"
            onSelect={() => void selectImage("product")}
            selected={product !== undefined}
          />
        ) : null}
        {mode === "product" ? (
          <label className="field-label">
            <span>Product name</span>
            <input
              disabled={controlsDisabled}
              onChange={(event) => setProductName(event.currentTarget.value)}
              type="text"
              value={productName}
            />
          </label>
        ) : null}
        <label className="field-label digital-human-narration">
          <span>Narration</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setScript(event.currentTarget.value)}
            rows={5}
            value={script}
          />
        </label>
        <label className="field-label">
          <span>Voice</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setVoiceId(event.currentTarget.value)}
            type="text"
            value={voiceId}
          />
        </label>
        <label className="field-label range-field">
          <span>Speech speed</span>
          <input
            aria-label="Speech speed"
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
          <span>Direction</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setUserDirection(event.currentTarget.value)}
            type="text"
            value={userDirection}
          />
        </label>
        <div className="field-label audio-field">
          <span>Reference audio</span>
          <button
            className="secondary-button"
            disabled={preparedTaskId === undefined || controlsDisabled}
            onClick={() => void selectReferenceAudio()}
            type="button"
          >
            <AudioLines aria-hidden="true" size={16} />
            <span>Select reference audio</span>
          </button>
          <output>{referenceAudio === undefined ? "None" : "Selected"}</output>
        </div>
      </div>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{error}</p>}
        <button
          className="action-button"
          disabled={
            !utilityReady ||
            loading ||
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

function RolePicker({
  disabled,
  label,
  onSelect,
  selected,
}: {
  readonly disabled: boolean;
  readonly label: "Character" | "Product";
  readonly onSelect: () => void;
  readonly selected: boolean;
}): React.JSX.Element {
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
          <span>{`Select ${label.toLowerCase()}`}</span>
        </button>
        <output>{selected ? "Selected" : "None"}</output>
      </div>
    </div>
  );
}
