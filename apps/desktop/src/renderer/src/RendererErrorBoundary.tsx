import {
  Component,
  type ErrorInfo,
  type ReactNode,
} from "react";

import { createTranslate, resolveSystemLocale } from "./localization/core.js";

interface RendererErrorBoundaryProps {
  readonly children: ReactNode;
  readonly onReload?: () => void;
}

interface RendererErrorBoundaryState {
  readonly failed: boolean;
}

export class RendererErrorBoundary extends Component<
  RendererErrorBoundaryProps,
  RendererErrorBoundaryState
> {
  override state: RendererErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): RendererErrorBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("ONEPIX_RENDERER_FATAL", Object.freeze({
      component_stack: info.componentStack ?? "unavailable",
      error_name: rendererErrorName(error),
    }));
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const t = createTranslate(resolveFallbackLocale());
    return (
      <main className="renderer-failure" role="alert">
        <section className="renderer-failure__card">
          <p className="renderer-failure__brand">{t("app.brand")}</p>
          <h1>{t("renderer.failure.heading")}</h1>
          <p>{t("renderer.failure.description")}</p>
          <p className="renderer-failure__code">
            {t("renderer.failure.code", { code: "renderer_failure" })}
          </p>
          <button
            className="action-button"
            onClick={this.props.onReload ?? reloadRenderer}
            type="button"
          >
            {t("renderer.failure.reload")}
          </button>
        </section>
      </main>
    );
  }
}

function resolveFallbackLocale() {
  const declared = document.documentElement.lang;
  return resolveSystemLocale([
    ...(declared.length === 0 ? [] : [declared]),
    ...navigator.languages,
  ]);
}

function reloadRenderer(): void {
  window.location.reload();
}

function rendererErrorName(error: unknown): string {
  const name = error instanceof Error ? error.name : "UnknownError";
  return /^[A-Za-z][A-Za-z0-9]{0,63}$/u.test(name) ? name : "UnknownError";
}
