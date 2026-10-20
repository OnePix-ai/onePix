import type {
  ProjectFileNodeV1,
  ProjectFilePreviewV1,
  WorkspaceFileScopeV1,
} from "@onepix/contracts";
import { ImageOff, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import type { TaskFileReferenceTarget } from
  "../tasks/task-file-reference.js";

interface ProjectFilePreviewProps {
  readonly api: Pick<OnePixApi["project"],
    "previewFile" | "referenceFile" | "referenceFileForAgent">;
  readonly node: ProjectFileNodeV1 | undefined;
  readonly referenceTarget?: TaskFileReferenceTarget | undefined;
  readonly scope: WorkspaceFileScopeV1;
}

const agentContextExtensions = new Set([".md", ".srt", ".txt", ".vtt"]);
const maxAgentContextBytes = 262_144;

export function ProjectFilePreview({
  api,
  node,
  referenceTarget,
  scope,
}: ProjectFilePreviewProps): React.JSX.Element {
  const { t } = useI18n();
  const [preview, setPreview] = useState<ProjectFilePreviewV1>();
  const [state, setState] = useState<"error" | "idle" | "loading" | "ready">("idle");
  const [referenceState, setReferenceState] = useState<"error" | "idle" | "loading">("idle");
  const mounted = useRef(false);
  const previewGeneration = useRef(0);
  const referenceGeneration = useRef(0);
  const originalAgentImports = useRef(new Map<string, string>());

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      previewGeneration.current += 1;
      referenceGeneration.current += 1;
    };
  }, []);

  const loadPreview = (): void => {
    const generation = ++previewGeneration.current;
    setPreview(undefined);
    setReferenceState("idle");
    if (node === undefined) {
      setState("idle");
      return;
    }
    setState("loading");
    void api.previewFile(scope, node.node_id).then(
      (next) => {
        if (mounted.current && previewGeneration.current === generation) {
          setPreview(next);
          setState("ready");
        }
      },
      () => {
        if (mounted.current && previewGeneration.current === generation) {
          setState("error");
        }
      },
    );
  };

  useEffect(() => {
    loadPreview();
  }, [api, node?.node_id, scopeKey(scope)]);

  useEffect(() => {
    referenceGeneration.current += 1;
    setReferenceState("idle");
  }, [node?.node_id, referenceTarget, scopeKey(scope)]);

  const directCompatible = referenceTarget?.kind === "direct" &&
    node?.media_type !== undefined && referenceTarget.accepts(node.media_type);
  const agentCompatible = referenceTarget?.kind === "agent" &&
    node !== undefined && acceptsAgentContextFile(node);
  const canReference = agentCompatible || directCompatible;

  const reference = (): void => {
    if (node === undefined || referenceTarget === undefined || !canReference) return;
    const target = referenceTarget;
    const generation = ++referenceGeneration.current;
    setReferenceState("loading");
    let originalOperation: string | undefined;
    if (target.kind === "agent") {
      const identity = JSON.stringify([target.planning, scope, node.node_id]);
      originalOperation = originalAgentImports.current.get(identity);
      if (originalOperation === undefined) {
        originalOperation = `planning_import_${crypto.randomUUID().replaceAll("-", "")}`;
        originalAgentImports.current.set(identity, originalOperation);
      }
    }
    const operation = target.kind === "agent"
      ? api.referenceFileForAgent(scope, node.node_id, {
        ...target.planning, operation_id: originalOperation!,
      })
      : api.referenceFile(scope, node.node_id, target.taskId);
    void operation.then(
      (value) => {
        if (!mounted.current || referenceGeneration.current !== generation) return;
        if (target.kind === "agent" && "document_id" in value) {
          target.receive(value);
        } else if (
          target.kind === "direct" &&
          "resource" in value &&
          node.media_type !== undefined
        ) {
          target.receive({
            displayName: value.display_name,
            mediaType: node.media_type,
            resource: value.resource,
          });
        }
        setReferenceState("idle");
      },
      () => {
        if (mounted.current && referenceGeneration.current === generation) {
          setReferenceState("error");
        }
      },
    );
  };

  if (node === undefined) {
    return <p className="file-preview-state">{t("workspace.files.select")}</p>;
  }

  return (
    <section aria-label={t("workspace.files.preview")} className="project-file-preview">
      <div className="project-file-preview-heading">
        <strong>{node.label}</strong>
        <span>{node.relative_path}</span>
      </div>
      {state === "loading" ? (
        <div className="file-preview-state" role="status">
          <LoaderCircle aria-hidden="true" className="spin" size={16} />
          {t("workspace.files.previewLoading")}
        </div>
      ) : state === "error" ? (
        <div className="file-panel-error" role="alert">
          <span>{t("workspace.files.previewFailed")}</span>
          <button
            aria-label={t("common.retry")}
            className="icon-button"
            onClick={loadPreview}
            title={t("common.retry")}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={14} />
          </button>
        </div>
      ) : preview === undefined ? null : preview.kind === "text" ? (
        <>
          {preview.asset_summary?<div className="file-preview-state" aria-label={t("assets.file.summary")}>
            <strong>{preview.asset_summary.name}</strong>
            <span>{t("assets.file.declaredViews",{count:preview.asset_summary.declared_views})}</span>
            <span>{t("assets.file.unverified")}</span>
            <span>{t(preview.asset_summary.assessment==="imported-claim"?"assets.file.importedAssessment":"assets.file.unassessed")}</span>
          </div>:null}
          <pre className="project-file-text-preview">{preview.text}</pre>
          {preview.truncated?<p className="muted">{t("assets.file.truncated")}</p>:null}
        </>
      ) : preview.kind === "unsupported" ? (
        <div className="file-preview-state">
          <ImageOff aria-hidden="true" size={16} />
          {t("workspace.files.unsupported")}
        </div>
      ) : Date.parse(preview.expires_at) <= Date.now() ? (
        <div className="file-preview-state">{t("workspace.files.expired")}</div>
      ) : preview.media_type === "video/mp4" ? (
        <video aria-label={preview.label} controls preload="metadata" src={preview.url} />
      ) : (
        <img alt={preview.label} src={preview.url} />
      )}
      <button
        className="secondary-button file-reference-button"
        disabled={!canReference || referenceState === "loading"}
        onClick={reference}
        type="button"
      >
        {t(referenceTarget?.kind === "agent"
          ? "workspace.files.referenceAgent"
          : "workspace.files.referenceTask")}
      </button>
      {referenceState === "error" ? (
        <p className="inline-error" role="alert">{t("workspace.files.referenceFailed")}</p>
      ) : null}
    </section>
  );
}

function scopeKey(scope: WorkspaceFileScopeV1): string {
  return scope.kind === "global" ? "global" : `project:${scope.project_id}`;
}

function acceptsAgentContextFile(node: ProjectFileNodeV1): boolean {
  const extensionIndex = node.label.lastIndexOf(".");
  const extension = extensionIndex < 0 ? "" : node.label.slice(extensionIndex).toLowerCase();
  return node.kind === "file" && node.size !== undefined && node.size > 0 &&
    node.size <= maxAgentContextBytes && agentContextExtensions.has(extension);
}
