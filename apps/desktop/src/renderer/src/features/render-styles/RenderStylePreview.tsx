import type { TemplateSummary } from "@onepix/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  TemplateContextPreview,
  type TemplateContextProjection,
} from "../templates/TemplatePreview.js";
import { defaultTemplateParameterValues } from "../templates/template-entry.js";

interface RenderStylePreviewProps {
  readonly api: OnePixApi["templates"];
  readonly template: TemplateSummary;
  readonly utilityReady: boolean;
}

export function RenderStylePreview({
  api,
  template,
  utilityReady,
}: RenderStylePreviewProps): React.JSX.Element {
  const { t } = useI18n();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.preview>>>();
  const [state, setState] = useState<TemplateContextProjection["state"]>("idle");
  const [revision, setRevision] = useState(0);
  const mounted = useRef(false);
  const request = useRef(0);
  const parameters = useMemo(
    () => defaultTemplateParameterValues(template),
    [template.digest, template.id, template.version],
  );
  const canvasName = `${template.canvas.width}x${template.canvas.height}`;
  const onLoad = useCallback(() => setState("ready"), []);
  const onError = useCallback(() => setState("error"), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current += 1;
    };
  }, []);

  useEffect(() => {
    const generation = ++request.current;
    setPreview(undefined);
    if (!utilityReady) {
      setState("idle");
      return;
    }
    setState("loading");
    const timer = window.setTimeout(() => {
      void api.preview({
        bundle: { digest: template.digest, id: template.id, version: template.version },
        parameters,
        resources: {},
      }).then(
        (value) => {
          if (!mounted.current || request.current !== generation) return;
          setPreview(value);
          setState("loading");
        },
        () => {
          if (mounted.current && request.current === generation) setState("error");
        },
      );
    }, 0);
    return () => window.clearTimeout(timer);
  }, [api, parameters, revision, template.digest, template.id, template.version, utilityReady]);

  const projection: TemplateContextProjection = {
    canvasName,
    onError,
    onLoad,
    preview,
    selected: template,
    state,
  };
  return (
    <div className="render-style-preview">
      <TemplateContextPreview projection={projection} />
      {state === "error" ? (
        <button
          className="secondary-button render-style-preview-retry"
          onClick={() => setRevision((value) => value + 1)}
          type="button"
        >
          {t("common.retry")}
        </button>
      ) : null}
    </div>
  );
}
