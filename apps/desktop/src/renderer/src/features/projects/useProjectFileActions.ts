import { MAX_HTML_PREVIEW_BYTES, type ProjectFileNodeV1, type ProjectFilePreviewV1, type WorkspaceFileScopeV1 } from "@onepix/contracts";
import {taskAgentFileReferenceSchema} from "@onepix/domain";
import { useLayoutEffect, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import type { TaskFileReferenceTarget } from "../tasks/task-file-reference.js";

interface FileActionsOptions {
  readonly api: Pick<OnePixApi["project"], "previewFile" | "referenceFile" | "referenceFileForAgent" | "captureFileForCreation">;
  readonly referenceAllowed?:boolean;
  readonly available: boolean;
  readonly node: ProjectFileNodeV1 | undefined;
  readonly referenceTarget?: TaskFileReferenceTarget | undefined;
  readonly scope: WorkspaceFileScopeV1;
  readonly revision: string;
}

export interface FilePreviewRequest {
  readonly selection: string;
  readonly generation: number;
  readonly status: "loading" | "ready" | "error";
  readonly value?: Extract<ProjectFilePreviewV1, { kind: "text" | "media" }>;
}

function fileExtension(label: string): string {
  const dot = label.lastIndexOf(".");
  return dot > 0 ? label.slice(dot).toLowerCase() : "";
}

function isHtml(extension: string): boolean {
  return extension === ".html" || extension === ".htm";
}

/** Local root row marker. Only the creation capture API accepts its explicit null native selection. */
export function workspaceRootFileSelection(label:string):ProjectFileNodeV1{return {schema_version:1,node_id:"__root__",relative_path:"",label,kind:"directory",expandable:true};}

/** Metadata gate only; the native owner still validates bytes, identity and access. */
function supportsPreview(node: ProjectFileNodeV1 | undefined): boolean {
  if (node?.kind !== "file" || node.size === undefined) return false;
  const extension = fileExtension(node.label);
  if (isHtml(extension)) return node.size <= MAX_HTML_PREVIEW_BYTES;
  if ([".json", ".md", ".markdown", ".txt", ".yaml", ".yml"].includes(extension)) {
    const manifest = node.label === "asset-manifest.v1.json" || node.label === "asset-transfer.v1.json";
    return node.size <= (manifest ? 1_000_000 : 65_536);
  }
  if (node.size <= 0) return false;
  if (extension === ".mp4" || extension === ".mov") return node.size <= 128 * 1_024 * 1_024;
  return [".jpg", ".jpeg", ".png", ".webp"].includes(extension) && node.size <= 20 * 1_024 * 1_024;
}

function acceptsAgentContextFile(node: ProjectFileNodeV1): boolean {
  const extension = fileExtension(node.label);
  return node.kind === "file" && node.size !== undefined && node.size > 0 &&
    node.size <= 262_144 && [".md", ".srt", ".txt", ".vtt"].includes(extension);
}

export function useProjectFileActions({ api, available, node, referenceTarget, scope, revision,referenceAllowed=true }: FileActionsOptions) {
  const selection = JSON.stringify([scope, node?.node_id, node?.label, node?.size, available, revision]);
  const [modal, setModal] = useState<FilePreviewRequest>();
  const [unsupported, setUnsupported] = useState<string>();
  const [referenceState, setReferenceState] = useState<"error" | "idle" | "loading">("idle");
  const previewGeneration = useRef(0);
  const referenceGeneration = useRef(0);
  const referenceInFlight = useRef(false);
  const originalAgentImports = useRef(new Map<string, string>());

  useLayoutEffect(() => {
    setModal(undefined);
    setUnsupported(undefined);
    return () => { ++previewGeneration.current; };
  }, [api, selection]);

  useLayoutEffect(() => {
    referenceInFlight.current = false;
    setReferenceState("idle");
    return () => { ++referenceGeneration.current; };
  }, [api, selection, referenceTarget]);

  const canPreview = available && supportsPreview(node) && unsupported !== selection;
  const browser = node !== undefined && isHtml(fileExtension(node.label));
  const previewBusy = browser && modal?.selection === selection && modal.status === "loading";
  const closePreview = (): void => {
    ++previewGeneration.current;
    setModal(undefined);
  };
  const openPreview = (): void => {
    if (!canPreview || previewBusy || node === undefined) return;
    const generation = ++previewGeneration.current;
    setModal({ selection, generation, status: "loading" });
    const request = browser
      ? api.previewFile(scope, node.node_id, "browser")
      : api.previewFile(scope, node.node_id);
    void request.then(value => {
      if (previewGeneration.current !== generation) return;
      if (value.kind === "unsupported") {
        setUnsupported(selection);
        setModal(undefined);
      } else if (value.kind === "browser") {
        setModal(undefined);
      } else if (browser || value.kind === "html") {
        setModal({ selection, generation, status: "error" });
      } else {
        setModal({ selection, generation, status: "ready", value });
      }
    }, () => {
      if (previewGeneration.current === generation) {
        setModal({ selection, generation, status: "error" });
      }
    });
  };

  const canReference = available && node!==undefined && (
    referenceTarget?.kind === "creation"
      ? referenceAllowed && api.captureFileForCreation!==undefined && JSON.stringify(referenceTarget.scope)===JSON.stringify(scope) && supportsCreationReference(node)
      : referenceTarget?.kind === "direct"
      ? node.kind==="file" && node.media_type !== undefined && referenceTarget.accepts(node.media_type)
        && (!referenceTarget.prepareReference || (referenceTarget.scope.kind === scope.kind
          && (scope.kind === "global" || referenceTarget.scope.kind === "project" && referenceTarget.scope.project_id === scope.project_id)))
      : referenceTarget?.kind === "agent" && acceptsAgentContextFile(node)
  );
  const reference = (): void => {
    if (!canReference || node === undefined || referenceTarget === undefined || referenceInFlight.current) return;
    const target = referenceTarget;
    const generation = ++referenceGeneration.current;
    referenceInFlight.current = true;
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
    const purpose = target.kind === "direct" && node.media_type
      ? target.importPurpose?.(node.media_type) ?? (["video/mp4", "video/quicktime"].includes(node.media_type) ? target.assetAnalysisSelection : undefined)
      : undefined;
    const operation = target.kind === "creation"
      ? api.captureFileForCreation!(scope,node.relative_path===""?null:node.node_id,target.taskSessionId)
      : target.kind === "agent"
      ? api.referenceFileForAgent(scope, node.node_id, { ...target.planning, operation_id: originalOperation! })
      : target.prepareReference
      ? target.prepareReference().then(({ task_id }) => {
          if (referenceGeneration.current !== generation) return;
          return api.referenceFile(scope, node.node_id, task_id, "compose");
        })
      : api.referenceFile(scope, node.node_id, target.taskId, ...(purpose ? [purpose] as const : []));
    void operation.then(async value => {
      if (referenceGeneration.current !== generation || !value) return;
      if(target.kind==="creation"){
        await target.receive(taskAgentFileReferenceSchema.parse(value));
      }else if (target.kind === "agent" && "document_id" in value) {
        target.receive(value);
      } else if (target.kind === "direct" && "resource" in value && node.media_type !== undefined) {
        target.receive({ displayName: value.display_name, mediaType: node.media_type, resource: value.resource });
      }
      if(referenceGeneration.current===generation){referenceInFlight.current = false;setReferenceState("idle");}
    }).catch(() => {
      if (referenceGeneration.current === generation) {
        referenceInFlight.current = false;
        setReferenceState("error");
      }
    });
  };

  return {
    canPreview, openPreview, closePreview, previewBusy,
    // The browser owns its own window. Keep focus on the launcher until it opens.
    modal: available && !previewBusy && modal?.selection === selection ? modal : undefined,
    canReference, reference,
    referenceBusy: referenceState === "loading",
    referenceFailed: referenceState === "error",
  };
}

function supportsCreationReference(node:ProjectFileNodeV1):boolean{
  if(node.kind==="directory")return true;
  if(node.size===undefined||node.size<=0)return false;
  const extension=fileExtension(node.label);
  if([".md",".txt",".srt",".vtt",".json",".yaml",".yml"].includes(extension))return node.size<=262_144;
  return [".png",".jpg",".jpeg",".webp",".mp4",".mov",".webm",".wav",".mp3",".m4a",".ogg",".flac"].includes(extension)&&node.size<=16*1024*1024;
}
