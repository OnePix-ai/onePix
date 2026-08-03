import type { AssetBasedAssetInputV1 } from "@onepix/application";
import type { TemplateSummary } from "@onepix/contracts";
import { FileImage, Film, Images, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  assetCreateTemplateId,
  createAssetPipelineRequest,
} from "./asset-create-request.js";

type Api = Window["onePix"];

export interface AssetCreateFormProps {
  readonly active: boolean;
  readonly api: Api;
  readonly onStartFailed: () => void;
  readonly onStarted: (taskId: string) => void;
  readonly onStarting: () => void;
  readonly prepareCycle: number;
  readonly utilityReady: boolean;
}

export function AssetCreateForm({
  active,
  api,
  onStartFailed,
  onStarted,
  onStarting,
  prepareCycle,
  utilityReady,
}: AssetCreateFormProps): React.JSX.Element {
  const [assets, setAssets] = useState<readonly AssetBasedAssetInputV1[]>([]);
  const [error, setError] = useState<string>();
  const [intent, setIntent] = useState("");
  const [loading, setLoading] = useState(true);
  const [preparedTaskId, setPreparedTaskId] = useState<string>();
  const [recoveryCycle, setRecoveryCycle] = useState(0);
  const [starting, setStarting] = useState(false);
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(30);
  const [template, setTemplate] = useState<TemplateSummary>();
  const [title, setTitle] = useState("");
  const importGeneration = useRef(0);
  const mounted = useRef(false);
  const prepareGeneration = useRef(0);
  const startGeneration = useRef(0);
  const startInFlight = useRef(false);
  const templateGeneration = useRef(0);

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
        const selected = candidates.find(({ id }) => id === assetCreateTemplateId);
        setTemplate(selected);
        if (selected === undefined) setError("Asset Create is unavailable");
      },
      () => {
        if (mounted.current && generation === templateGeneration.current) {
          setTemplate(undefined);
          setError("Asset Create is unavailable");
        }
      },
    );
  }, [api]);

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
          setError("Asset Create is unavailable");
        }
      },
    );
  }, [api, prepareCycle, recoveryCycle]);

  const selectAssets = useCallback(async () => {
    const taskId = preparedTaskId;
    if (taskId === undefined || active) return;
    const generation = ++importGeneration.current;
    setError(undefined);
    try {
      const selected = await api.resource.selectAssets(taskId);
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
        setError("Assets could not be imported");
      }
    }
  }, [active, api, preparedTaskId]);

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
      setError("Select at least one asset");
      return;
    }
    let request;
    try {
      request = createAssetPipelineRequest({
        assets,
        intent,
        targetDurationSeconds,
        template,
        title,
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
          <span>Assets</span>
          <div className="asset-picker-row">
            <button
              className="secondary-button"
              disabled={preparedTaskId === undefined || controlsDisabled}
              onClick={() => void selectAssets()}
              type="button"
            >
              <Images aria-hidden="true" size={16} />
              <span>Select assets</span>
            </button>
            <output>{assets.length === 0 ? "None" : `${String(assets.length)} selected`}</output>
          </div>
          {assets.length === 0 ? null : (
            <ul aria-label="Selected assets" className="asset-list">
              {assets.map((asset) => (
                <li key={asset.resource.id}>
                  {asset.kind === "image"
                    ? <FileImage aria-hidden="true" size={16} />
                    : <Film aria-hidden="true" size={16} />}
                  <span>{asset.display_name}</span>
                  <span className="asset-kind">{asset.kind}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <label className="asset-intent-field field-label">
          <span>Direction</span>
          <textarea
            disabled={controlsDisabled}
            onChange={(event) => setIntent(event.currentTarget.value)}
            rows={5}
            value={intent}
          />
        </label>
        <label className="field-label">
          <span>Title</span>
          <input
            disabled={controlsDisabled}
            onChange={(event) => setTitle(event.currentTarget.value)}
            type="text"
            value={title}
          />
        </label>
        <DurationField
          disabled={controlsDisabled}
          onChange={setTargetDurationSeconds}
          value={targetDurationSeconds}
        />
      </div>
      <div className="quick-create-actions">
        {error === undefined ? null : <p className="error-text" role="alert">{error}</p>}
        <button
          className="action-button"
          disabled={
            !utilityReady ||
            loading ||
            preparedTaskId === undefined ||
            template === undefined ||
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

function DurationField({
  disabled,
  onChange,
  value,
}: {
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
  readonly value: number;
}): React.JSX.Element {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="field-label">
      <span>Duration (seconds)</span>
      <input
        disabled={disabled}
        max={120}
        min={15}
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
