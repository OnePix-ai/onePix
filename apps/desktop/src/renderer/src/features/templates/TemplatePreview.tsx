import {
  ImageOff,
  LoaderCircle,
  MousePointerClick,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  IpcRequest,
  TemplateParameterSummary,
  TemplateSummary,
  ipcChannels,
} from "@onepix/contracts";
import { useI18n } from "../../localization/LocaleProvider.js";

type Api = Window["onePix"];
type ParameterValue = boolean | number | string;
type ParameterValues = Record<string, ParameterValue>;
type PreviewRequest = IpcRequest<typeof ipcChannels.templatePreview>;
type PreviewState = "error" | "idle" | "loading" | "ready";
type CatalogState = "error" | "loading" | "ready";

export interface TemplateContextProjection {
  readonly canvasName: string | undefined;
  readonly onError: () => void;
  readonly onLoad: () => void;
  readonly preview: Awaited<ReturnType<Api["templates"]["preview"]>> | undefined;
  readonly selected: TemplateSummary | undefined;
  readonly state: PreviewState;
}

interface TemplatePreviewProps {
  active: boolean;
  api: Api;
  readonly onContextChange?: (projection: TemplateContextProjection) => void;
  onUseTemplate(template: TemplateSummary): void;
  readonly showPreview?: boolean;
  utilityReady: boolean;
}

function templateSelectionKey(template: TemplateSummary): string {
  return JSON.stringify([template.id, template.version, template.digest]);
}

function defaultParameterValues(template: TemplateSummary): ParameterValues {
  const values: ParameterValues = {};
  for (const [name, schema] of Object.entries(template.parameters)) {
    if (schema.default !== undefined) {
      values[name] = schema.default;
    } else if (schema.enum !== undefined) {
      values[name] = schema.enum[0]!;
    } else if (schema.type === "boolean") {
      values[name] = false;
    } else if (schema.type === "integer") {
      const minimum =
        schema.minimum === undefined ? undefined : Math.ceil(schema.minimum);
      const maximum =
        schema.maximum === undefined ? undefined : Math.floor(schema.maximum);
      values[name] =
        minimum ?? (maximum === undefined ? 0 : Math.min(0, maximum));
    } else if (schema.type === "number") {
      values[name] =
        schema.minimum ??
        (schema.maximum === undefined ? 0 : Math.min(0, schema.maximum));
    } else {
      values[name] = "";
    }
  }
  return values;
}

function previewUrl(id: string, digest: string): string {
  return `onepix-media://${id}/${digest}.png`;
}

function ParameterControl({
  name,
  onChange,
  schema,
  value,
}: {
  name: string;
  onChange(value: ParameterValue): void;
  schema: TemplateParameterSummary;
  value: ParameterValue;
}): React.JSX.Element {
  if (schema.enum !== undefined) {
    return (
      <label className="parameter-field">
        <span>{name}</span>
        <select
          onChange={(event) => {
            const index = Number(event.currentTarget.value);
            const next = schema.enum?.[index];
            if (next !== undefined) {
              onChange(next);
            }
          }}
          value={String(schema.enum.findIndex((candidate) => Object.is(candidate, value)))}
        >
          {schema.enum.map((candidate, index) => (
            <option key={`${typeof candidate}:${String(candidate)}`} value={index}>
              {String(candidate)}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (schema.type === "boolean") {
    return (
      <label className="parameter-toggle">
        <input
          checked={value === true}
          onChange={(event) => onChange(event.currentTarget.checked)}
          type="checkbox"
        />
        <span>{name}</span>
      </label>
    );
  }

  if (schema.type === "integer" || schema.type === "number") {
    return (
      <label className="parameter-field">
        <span>{name}</span>
        <input
          max={schema.maximum}
          min={schema.minimum}
          onChange={(event) => {
            if (event.currentTarget.value === "") {
              return;
            }
            const next = Number(event.currentTarget.value);
            if (Number.isFinite(next)) {
              onChange(next);
            }
          }}
          step={schema.type === "integer" ? 1 : "any"}
          type="number"
          value={typeof value === "number" ? value : 0}
        />
      </label>
    );
  }

  return (
    <label className="parameter-field">
      <span>{name}</span>
      <input
        onChange={(event) => onChange(event.currentTarget.value)}
        type="text"
        value={typeof value === "string" ? value : ""}
      />
    </label>
  );
}

export function TemplatePreview({
  active,
  api,
  onContextChange,
  onUseTemplate,
  showPreview = true,
  utilityReady,
}: TemplatePreviewProps): React.JSX.Element {
  const { t } = useI18n();
  const [catalogGeneration, setCatalogGeneration] = useState(0);
  const [catalogState, setCatalogState] = useState<CatalogState>("loading");
  const [parameters, setParameters] = useState<ParameterValues>({});
  const [preview, setPreview] = useState<
    Awaited<ReturnType<Api["templates"]["preview"]>> | undefined
  >();
  const [previewGeneration, setPreviewGeneration] = useState(0);
  const [previewState, setPreviewState] = useState<PreviewState>("idle");
  const [selectedKey, setSelectedKey] = useState("");
  const [templates, setTemplates] = useState<readonly TemplateSummary[]>([]);
  const catalogRequest = useRef(0);
  const mounted = useRef(false);
  const previewRequest = useRef(0);

  const visibleTemplates = useMemo(
    () => templates.filter((template) => !template.hidden),
    [templates],
  );
  const selected = visibleTemplates.find(
    (template) => templateSelectionKey(template) === selectedKey,
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      catalogRequest.current += 1;
      previewRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    const generation = ++catalogRequest.current;
    setCatalogState("loading");
    const timer = window.setTimeout(() => {
      void api.templates.list().then(
        (items) => {
          if (!mounted.current || catalogRequest.current !== generation) {
            return;
          }
          const visible = items.filter((template) => !template.hidden);
          setTemplates(items);
          setSelectedKey(
            visible[0] === undefined ? "" : templateSelectionKey(visible[0]),
          );
          setParameters(
            visible[0] === undefined ? {} : defaultParameterValues(visible[0]),
          );
          setCatalogState("ready");
        },
        () => {
          if (mounted.current && catalogRequest.current === generation) {
            setTemplates([]);
            setSelectedKey("");
            setParameters({});
            setCatalogState("error");
          }
        },
      );
    }, 0);
    return () => window.clearTimeout(timer);
  }, [api, catalogGeneration]);

  useEffect(() => {
    const generation = ++previewRequest.current;
    setPreview(undefined);
    if (selected === undefined || !utilityReady) {
      setPreviewState("idle");
      return;
    }

    setPreviewState("loading");
    const request: PreviewRequest = {
      bundle: {
        digest: selected.digest,
        id: selected.id,
        version: selected.version,
      },
      parameters,
      resources: {},
    };
    const timer = window.setTimeout(() => {
      void api.templates.preview(request).then(
        (nextPreview) => {
          if (
            mounted.current &&
            previewRequest.current === generation
          ) {
            setPreview(nextPreview);
            setPreviewState("loading");
          }
        },
        () => {
          if (
            mounted.current &&
            previewRequest.current === generation
          ) {
            setPreviewState("error");
          }
        },
      );
    }, 0);
    return () => window.clearTimeout(timer);
  }, [api, parameters, previewGeneration, selected, utilityReady]);

  const chooseTemplate = (key: string): void => {
    previewRequest.current += 1;
    const next = visibleTemplates.find(
      (template) => templateSelectionKey(template) === key,
    );
    setSelectedKey(key);
    setParameters(next === undefined ? {} : defaultParameterValues(next));
    setPreview(undefined);
    setPreviewState(next === undefined ? "idle" : "loading");
  };

  const changeParameter = (name: string, value: ParameterValue): void => {
    previewRequest.current += 1;
    setParameters((current) => ({ ...current, [name]: value }));
    setPreview(undefined);
    setPreviewState("loading");
  };

  const retryPreview = (): void => {
    previewRequest.current += 1;
    setPreviewState("loading");
    setPreviewGeneration((generation) => generation + 1);
  };

  const canvasName =
    selected === undefined
      ? undefined
      : `${selected.canvas.width}x${selected.canvas.height}`;
  const previewLoaded = useCallback((): void => setPreviewState("ready"), []);
  const previewFailed = useCallback((): void => setPreviewState("error"), []);

  useEffect(() => {
    onContextChange?.({
      canvasName,
      onError: previewFailed,
      onLoad: previewLoaded,
      preview,
      selected,
      state: previewState,
    });
  }, [
    canvasName,
    onContextChange,
    preview,
    previewFailed,
    previewLoaded,
    previewState,
    selected,
  ]);

  return (
    <section
      aria-labelledby="templates-heading"
      className="workbench-band template-band"
      id="templates"
    >
      <div className="band-content template-content">
        <div className="section-heading">
          <div>
            <p className="section-kicker">{t("templates.kicker")}</p>
            <h2 id="templates-heading">{t("templates.heading")}</h2>
          </div>
          {previewState === "error" ? (
            <button
              aria-label={t("templates.retryPreview")}
              className="icon-button"
              onClick={retryPreview}
              title={t("templates.retryPreview")}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={17} />
            </button>
          ) : null}
        </div>

        {catalogState === "loading" ? (
          <p className="quiet-text template-status">{t("templates.loading")}</p>
        ) : null}
        {catalogState === "error" ? (
          <div className="template-status">
            <p className="error-text" role="alert">{t("templates.unavailable")}</p>
            <button
              className="secondary-button"
              onClick={() => setCatalogGeneration((generation) => generation + 1)}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={16} />
              <span>{t("common.retry")}</span>
            </button>
          </div>
        ) : null}
        {catalogState === "ready" && visibleTemplates.length === 0 ? (
          <p className="quiet-text template-status">{t("templates.empty")}</p>
        ) : null}

        {catalogState === "ready" && selected !== undefined ? (
          <div className={`template-grid${showPreview ? "" : " template-grid--catalog-only"}`}>
            <div className="template-controls">
              <label className="parameter-field">
                <span>{t("templates.selection")}</span>
                <select
                  onChange={(event) => chooseTemplate(event.currentTarget.value)}
                  value={selectedKey}
                >
                  {visibleTemplates.map((template) => (
                    <option
                      key={templateSelectionKey(template)}
                      value={templateSelectionKey(template)}
                    >
                      {template.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <div className="parameter-grid">
                {Object.entries(selected.parameters).map(([name, schema]) => (
                  <ParameterControl
                    key={name}
                    name={name}
                    onChange={(value) => changeParameter(name, value)}
                    schema={schema}
                    value={parameters[name] ?? defaultParameterValues(selected)[name]!}
                  />
                ))}
              </div>
              <button
                className="secondary-button template-use-button"
                disabled={active}
                onClick={() => onUseTemplate(selected)}
                type="button"
              >
                <MousePointerClick aria-hidden="true" size={16} />
                <span>{t("templates.use")}</span>
              </button>
            </div>

            {showPreview ? <TemplateContextPreview projection={{
              canvasName,
              onError: previewFailed,
              onLoad: previewLoaded,
              preview,
              selected,
              state: previewState,
            }} /> : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function TemplateContextPreview({
  projection,
}: {
  readonly projection: TemplateContextProjection;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <section aria-label={t("templates.contextPreview")} className="template-context-preview">
      <div
        aria-busy={projection.state === "loading"}
        className="preview-stage"
        data-canvas={projection.canvasName}
      >
        {projection.preview === undefined || projection.selected === undefined ? null : (
          <img
            alt={projection.selected.displayName}
            onError={projection.onError}
            onLoad={projection.onLoad}
            src={previewUrl(projection.preview.id, projection.preview.digest)}
          />
        )}
        {projection.state === "loading" ? (
          <div className="preview-state" role="status">
            <LoaderCircle aria-hidden="true" className="spin" size={20} />
            <span>{t("templates.rendering")}</span>
          </div>
        ) : null}
        {projection.state === "idle" ? (
          <div className="preview-state">
            <ImageOff aria-hidden="true" size={20} />
            <span>{t("templates.previewUnavailable")}</span>
          </div>
        ) : null}
        {projection.state === "error" ? (
          <div className="preview-state" role="alert">
            <ImageOff aria-hidden="true" size={20} />
            <span>{t("templates.previewFailed")}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
