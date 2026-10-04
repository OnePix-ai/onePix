import { ImageOff, LoaderCircle } from "lucide-react";

import type { TemplateSummary } from "@onepix/contracts";
import { useI18n } from "../../localization/LocaleProvider.js";

type Api = Window["onePix"];
type PreviewState = "error" | "idle" | "loading" | "ready";

export interface TemplateContextProjection {
  readonly canvasName: string | undefined;
  readonly onError: () => void;
  readonly onLoad: () => void;
  readonly preview: Awaited<ReturnType<Api["templates"]["preview"]>> | undefined;
  readonly selected: TemplateSummary | undefined;
  readonly state: PreviewState;
}

function previewUrl(id: string, digest: string): string {
  return `onepix-media://${id}/${digest}.png`;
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
