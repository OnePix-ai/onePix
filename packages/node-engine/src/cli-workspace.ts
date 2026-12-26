import { extname, join } from "node:path";

import type { CreationCliHost, CreationCliRequest } from "@onepix/agent-execution";
import { canonicalCreationValue, type CreationStateV2, type ProductionMediaReaderV1 } from "@onepix/application";
import type { TaskWorkspaceSelectionV1, WorkspaceFileScopeV1 } from "@onepix/contracts";
import { supportsQwenVisionVideo, previewMediaExtensions, type ArtifactRecord, type ArtifactRef, type TaskId, type TaskSessionId } from "@onepix/domain";
import { MAX_TASK_RESOURCE_BYTES } from "@onepix/persistence";

import type { createNodeCreationHost } from "./host.js";
import { attachmentErrorCode, type NativeCreationFileReferences } from "./internal/main/creation-file-references.js";
import { videoSourceFileLimit, type ProjectBrowserSource, type ProjectFileService } from "./internal/main/project-file-service.js";
import type { ProjectService } from "./internal/main/project-service.js";
import { GLOBAL_OUTPUT_PROJECT_ID } from "./internal/utility/project-output-publisher.js";
import { creationPreviewMediaType } from "./internal/utility/task-session/creation-preview.js";
import { readCliCloudTasks } from "./cli-recovery.js";

type WorkspaceCommand = Extract<CreationCliRequest, {
  command: "files" | "file-preview" | "file-references" | "file-reference" | "artifacts" | "artifact-preview" | "export";
}>;
type WorkspaceResult = Awaited<ReturnType<CreationCliHost["execute"]>>;
type Host = Awaited<ReturnType<typeof createNodeCreationHost>>;

export interface CliWorkspaceDependencies {
  readonly isEpisodeBatch: (taskId:string) => Promise<boolean>;
  readonly measure?: (source:ProductionMediaReaderV1, record:ArtifactRecord, signal:AbortSignal) => ReturnType<typeof import("./cli-media.js").measureCliVideo>;
  readonly temporaryVideoHostingEnabled?: () => Promise<boolean>;
  readonly desktopBrowser?: (source: ProjectBrowserSource, signal: AbortSignal) => Promise<void>;
  readonly files: Pick<ProjectFileService, "listRelativePage" | "openBrowser" | "preview" | "reference" | "resolveRelativeNode" | "statRelative" | "workspaceRoot">;
  readonly fileReferences: Pick<NativeCreationFileReferences, "capture" | "captureLocal">;
  readonly projectService: () => Pick<ProjectService, "createTaskWorkspaces">;
  readonly host: Pick<Host, "artifactStore" | "creationEntry" | "cloudTasks" | "projectOutputIntentStore" | "publishOutput" | "taskStore" | "taskWorkspaceStore">;
}

function conflict() {
  return Object.assign(Error("workspace_reference_conflict"), { code: "REVISION_CONFLICT" });
}

function unavailable() {
  return Object.assign(Error("workspace_artifact_unavailable"), { code: "HOST_UNAVAILABLE" });
}

function workspaceScope(workspace: Pick<TaskWorkspaceSelectionV1, "project_id" | "output_policy">): WorkspaceFileScopeV1 {
  if (workspace.output_policy === "global") return { kind: "global" };
  if (!workspace.project_id) throw conflict();
  return { kind: "project", project_id: workspace.project_id };
}

function sessionScope(state: CreationStateV2): WorkspaceFileScopeV1 {
  return workspaceScope({ output_policy: state.session.scope, project_id: state.session.project_id });
}

function same(left: unknown, right: unknown) {
  return canonicalCreationValue(left) === canonicalCreationValue(right);
}

function documentReferences(state: CreationStateV2): ArtifactRef[] {
  return state.document.artifacts.flatMap(artifact => typeof artifact.content === "string" ? [] : [artifact.content]);
}

function reviewReferences(state: CreationStateV2): ArtifactRef[] {
  const phase = state.production_phase;
  const derivation = phase?.derivations?.at(-1);
  const phasePreview = derivation === undefined ? phase?.preview : derivation.preview;
  const stage = state.pipeline_stage_review;
  return [
    ...(phase?.review.document_revision === state.document.revision && phasePreview ? [phasePreview] : []),
    ...(stage?.work.revision === state.document.revision ? stage.artifacts : []),
  ];
}

function recordMediaType(record: ArtifactRecord): string | undefined {
  return Object.entries(previewMediaExtensions).find(([type, extension]) =>
    type.startsWith(`${record.kind}/`) && `.${extension}` === extname(record.path).toLowerCase()
  )?.[0];
}

async function readRange(source: ProductionMediaReaderV1, offset: number, size: number) {
  const buffer = Buffer.alloc(size);
  let filled = 0;
  while (filled < buffer.length) {
    const length = Math.min(65_536, buffer.length - filled);
    const { bytesRead } = await source.read(buffer, filled, length, offset + filled);
    if (bytesRead < 1 || bytesRead > length) throw unavailable();
    filled += bytesRead;
  }
  return buffer;
}

export function createCliWorkspace({ measure, files, desktopBrowser, fileReferences, projectService, host, temporaryVideoHostingEnabled, isEpisodeBatch }: CliWorkspaceDependencies) {
  const { artifactStore, creationEntry, taskWorkspaceStore } = host;

  async function matchingRecord(records: readonly ArtifactRecord[], ref: ArtifactRef) {
    const matching = records.filter(record => record.task_id === ref.task_id && record.kind === ref.kind && record.sha256 === ref.digest);
    if (matching.length === 1) return matching[0];
    if (matching.length === 0 || ref.kind !== "video") return undefined;
    const final = await creationEntry.originalFinalArtifactLocation(ref);
    return final && matching.find(record => record.path === final.path && record.size === final.size);
  }

  async function prepareTaskWorkspace(taskId: TaskId, workspace: TaskWorkspaceSelectionV1): Promise<void> {
    // File captures and starts (including episode children) hold this task's
    // native lease here. A preflight check alone cannot close the race.
    if (await isEpisodeBatch(taskId)) throw Object.assign(Error("episode_batch_id_reserved"),{code:"IDENTITY_CONFLICT"});
    const scope = workspaceScope(workspace);
    if ((await taskWorkspaceStore.load(taskId)) === undefined) {
      try {
        await projectService().createTaskWorkspaces([taskId], workspace);
      } catch (error) {
        const competing = await taskWorkspaceStore.load(taskId);
        if (competing === undefined) throw error;
        if (!same(workspaceScope(competing), scope)) throw conflict();
        return;
      }
    }
    const prepared = await taskWorkspaceStore.load(taskId);
    if (!prepared || !same(workspaceScope(prepared), scope)) throw conflict();
  }

  async function currentWork(id: TaskSessionId, revision?: number) {
    const state = await creationEntry.sessions.get(id);
    if (!state) throw unavailable();
    if (revision !== undefined && state.document.revision !== revision) throw conflict();
    return state;
  }

  async function recheckWork(id: TaskSessionId, state: CreationStateV2) {
    const current = await currentWork(id, state.document.revision);
    if (current.document.id !== state.document.id || !same(sessionScope(current), sessionScope(state))) throw conflict();
  }

  async function checkArtifactScope(state: CreationStateV2, artifact: ArtifactRef) {
    const workspace = await taskWorkspaceStore.load(artifact.task_id);
    if (!workspace || !same(workspaceScope(workspace), sessionScope(state))) throw conflict();
  }

  async function referenceFile(input: Extract<WorkspaceCommand, {command: "file-reference"}>["input"], signal: AbortSignal,
    progress: (step: "resolve"|"verify"|"prepare"|"capture")=>void = ()=>{}) {
    if (input.kind === "agent") {
      const target = { scope: input.scope, ...(input.task_session_id && { task_session_id: input.task_session_id }) };
      if ("absolute_path" in input) {
        progress("capture");
        try {
          const file_reference = await fileReferences.captureLocal({ ...target, absolute_path: input.absolute_path }, signal);
          return { file_reference };
        } catch (error) {
          signal.throwIfAborted();
          // Preserve host conflicts and retryable I/O failures. Only return a
          // known, path-free intake reason for a rejected attachment.
          if (error && typeof error === "object" && "code" in error) throw error;
          return { error: attachmentErrorCode(error).toUpperCase(), failed_stage: "capture", retryable: false };
        }
      }
      progress("resolve");
      const node = await files.resolveRelativeNode(input.scope, input.relative_path);
      progress("capture");
      return { file_reference: await fileReferences.capture({ ...target, node_id: node.node_id }, signal) };
    }
    if (!same(workspaceScope(input.workspace), input.scope)) throw conflict();
    const stage = async (active: AbortSignal) => {
      progress("resolve");
      const existing = await taskWorkspaceStore.load(input.task_id);
      if (existing && !same(workspaceScope(existing), input.scope)) throw conflict();
      if (await host.taskStore.loadRun(input.task_id) || await creationEntry.originalAdmission(input.task_id)) throw conflict();
      const qwenVideo = supportsQwenVisionVideo(input.analysis_selection) && /\.(mp4|mov)$/iu.test(input.relative_path) &&
        await temporaryVideoHostingEnabled?.() === true;
      const purpose = input.purpose ?? (qwenVideo ? "qwen-vision" : undefined);
      const limit = purpose ? videoSourceFileLimit(input.relative_path, purpose) : MAX_TASK_RESOURCE_BYTES;
      if (limit === undefined) throw conflict();
      const { node, sha256 } = await files.statRelative({
        scope: input.scope, relative_path: input.relative_path, max_bytes: limit, signal: active,
      });
      progress("verify");
      if (node.kind !== "file" || sha256 === null) throw conflict();
      if (input.expected_sha256 !== undefined && sha256 !== input.expected_sha256)
        throw Object.assign(conflict(),{reason:"FILE_CHANGED"});
      progress("prepare");
      await prepareTaskWorkspace(input.task_id, input.workspace);
      progress("capture");
      return files.reference({ scope: input.scope, node_id: node.node_id, task_id: input.task_id }, {
        expectedSha256: sha256,
        maxBytes: limit,
        async admit() {
          active.throwIfAborted();
          const workspace = await taskWorkspaceStore.loadSnapshot(input.task_id);
          if (!workspace || !same(workspaceScope(workspace), input.scope)) throw conflict();
        },
      }, active);
    };
    const owner = creationEntry.dependencies.ownership;
    return owner ? owner.withTask(input.task_id, signal, stage) : stage(signal);
  }

  async function mediaInfo(record:ArtifactRecord,signal:AbortSignal) {
    if (!measure || record.kind !== "video") return null;
    return artifactStore.withVerifiedSource(record, async source => {
      try {
        return await measure(source,record,signal);
      } catch {
        // A probe is supplementary. Preserve export of an otherwise verified file.
        signal.throwIfAborted();
        return null;
      }
    },signal);
  }

  async function listArtifacts(input: Extract<WorkspaceCommand, {command: "artifacts"}>["input"], signal: AbortSignal) {
    const state = await currentWork(input.task_session_id, input.document_revision);
    const refs = new Map([...documentReferences(state), ...reviewReferences(state)].map(artifact => [canonicalCreationValue(artifact), artifact]));
    // Only expose verified recovery receipts belonging to this session. They
    // have preview rights but no publication rights until explicitly adopted.
    const recovered = new Set<string>();
    for (const op of state.operations ?? []) {
      if (op.status !== "failed" || op.provider_id !== "desktop_pipeline") continue;
      const call = op.provider_calls?.find(c => c.provider_task_id === op.provider_receipt &&
        (c.capability === "video" || c.capability === "image") && c.status === "succeeded");
      if (!call) continue;
      signal.throwIfAborted();
      const id = call.provider_task_id;
      const admission = await creationEntry.originalAdmission(id);
      if (admission?.task_session_id !== input.task_session_id || admission.task_id !== id || admission.operation_id !== op.id) continue;
      const rows = await readCliCloudTasks(host, id, signal);
      for (const row of rows) {
        if (row.status !== "downloaded" || !row.artifact) continue;
        const key = canonicalCreationValue(row.artifact);
        if (refs.has(key)) continue;
        recovered.add(key);
        refs.set(key, row.artifact);
      }
    }
    const manifests = new Map<TaskId, readonly ArtifactRecord[]>();
    const artifacts = [];
    for (const artifact of refs.values()) {
      signal.throwIfAborted();
      let records = manifests.get(artifact.task_id);
      if (!records) {
        await checkArtifactScope(state, artifact);
        records = await artifactStore.list(artifact.task_id);
        manifests.set(artifact.task_id, records);
      }
      const record = await matchingRecord(records, artifact);
      if (!record) {
        artifacts.push({ artifact, availability: "unavailable" as const });
        continue;
      }
      const mediaType = recordMediaType(record);
      const source = recovered.has(canonicalCreationValue(artifact));
      const intent = source ? undefined : await host.projectOutputIntentStore.load(artifact.task_id);
      artifacts.push({
        artifact, availability: "ready" as const, byte_count: record.size, sha256: record.sha256,
        ...(mediaType ? { media_type: mediaType } : {}),
        published: intent?.state === "committed",
        ...(artifact.kind==="video" ? {media_info:await mediaInfo(record,signal)} : {}),
        ...(source && {recovered:true}),
        final: !source && artifact.kind === "video" && await creationEntry.verifyOriginalFinalArtifact(artifact),
      });
    }
    await recheckWork(input.task_session_id, state);
    return { schema_version: 1, task_session_id: input.task_session_id, document_revision: state.document.revision, artifacts };
  }

  async function previewArtifact(input: Extract<WorkspaceCommand, {command: "artifact-preview"}>["input"], signal: AbortSignal) {
    const state = await currentWork(input.task_session_id, input.document_revision);
    const declared = documentReferences(state).some(ref => same(ref, input.artifact));
    const approvedReview = reviewReferences(state).some(ref => same(ref, input.artifact)) && (
      await creationEntry.dependencies.phasePreview?.(input.task_session_id, input.document_revision, input.artifact, signal)
      || await creationEntry.dependencies.productionView?.verifyPreview(input.task_session_id, input.document_revision, input.artifact, signal)
    );
    if (!declared && !approvedReview) {
      // An independently recovered download is not yet part of the document.
      // Authorize only its exact receipt for this session, without granting publication.
      const taskId = input.artifact.task_id;
      const admission = await creationEntry.originalAdmission(taskId);
      if (admission?.task_session_id !== input.task_session_id || admission.task_id !== taskId) throw conflict();
      const rows = await readCliCloudTasks(host, taskId, signal);
      if (!rows.some(row => row.status === "downloaded" && row.artifact && same(row.artifact, input.artifact))) throw conflict();
    }
    await checkArtifactScope(state, input.artifact);
    const record = await matchingRecord(await artifactStore.list(input.artifact.task_id), input.artifact);
    if (!record) throw unavailable();
    const offset = input.offset ?? 0;
    if (offset > record.size) throw conflict();
    const size = Math.min(input.limit ?? 262_144, record.size - offset);
    const result = await artifactStore.withVerifiedSource(record, async source => {
      const media_type = creationPreviewMediaType(input.artifact.kind, await readRange(source, 0, Math.min(record.size, 12)));
      if (!media_type) throw unavailable();
      const bytes = await readRange(source, offset, size);
      return {
        schema_version: 1, artifact: input.artifact, document_revision: input.document_revision,
        media_type, byte_count: record.size, sha256: record.sha256, offset,
        data_base64: bytes.toString("base64"), next_offset: offset + size < record.size ? offset + size : null,
      };
    }, signal);
    await recheckWork(input.task_session_id, state);
    return result;
  }

  async function exportArtifact(input: Extract<WorkspaceCommand, {command: "export"}>["input"], signal: AbortSignal) {
    const check = async () => {
      const state = await currentWork(input.task_session_id, input.document_revision);
      if (!documentReferences(state).some(ref => same(ref, input.artifact))) throw conflict();
      return state;
    };
    const state = await check();
    const ref = input.artifact;
    await checkArtifactScope(state, ref);
    const record = await matchingRecord(await artifactStore.list(ref.task_id), ref);
    if (!record) throw unavailable();
    let receipt = await host.projectOutputIntentStore.load(ref.task_id);
    if (receipt?.state !== "committed") {
      await host.publishOutput(ref.task_id, signal, async () => { await check(); });
      receipt = await host.projectOutputIntentStore.load(ref.task_id);
    }
    if (!receipt || receipt.state !== "committed" || receipt.task_id !== ref.task_id) throw unavailable();
    const scope = sessionScope(state);
    if (receipt.project_id !== (scope.kind === "project" ? scope.project_id : GLOBAL_OUTPUT_PROJECT_ID)) throw conflict();
    const root = await files.workspaceRoot(scope);
    if (root.root_identity !== receipt.expected_root_identity || root.revision !== receipt.expected_project_revision) throw conflict();
    const output_path = `onepix-output/${receipt.output_owner_task_id}/media/${ref.task_id}/${record.path}`;
    const committed = await files.statRelative({ scope, relative_path: output_path, max_bytes: record.size, signal });
    if (committed.sha256 !== record.sha256 || committed.node.size !== record.size) throw unavailable();
    const media = ref.kind==="video" ? {media_info:await mediaInfo(record,signal)} : {};
    if (!same(root, await files.workspaceRoot(scope))) throw conflict();
    if (!same(receipt, await host.projectOutputIntentStore.load(ref.task_id))) throw conflict();
    await recheckWork(input.task_session_id, state);
    return {
      ...media, task_session_id:input.task_session_id, document_revision:input.document_revision,
      artifact: ref, byte_count: record.size, sha256: ref.digest, output_path,
      output_absolute_path: join(root.canonical, ...output_path.split("/")),
    };
  }

  return {
    prepareTaskWorkspace,
    async execute(command: WorkspaceCommand, signal: AbortSignal): Promise<WorkspaceResult> {
      signal.throwIfAborted();
      switch (command.command) {
        case "files": return { status: "ready", value: await files.listRelativePage(command.input) };
        case "file-preview": {
          const { scope, relative_path } = command.input;
          const node = await files.resolveRelativeNode(scope, relative_path);
          signal.throwIfAborted();
          const markdown = /\.(?:md|markdown)$/iu.test(node.label);
          if (node.kind !== "file" || (!markdown && (!/\.html?$/iu.test(node.label) || command.input.view==="source"))) throw unavailable();
          if (command.input.view === "browser") {
            if (!desktopBrowser || markdown) throw unavailable();
            const source = await files.openBrowser({ scope, node_id: node.node_id });
            signal.throwIfAborted();
            if (source.entry !== node.relative_path) throw unavailable();
            await desktopBrowser(source, signal);
            signal.throwIfAborted();
            return { status: "ready", value: { schema_version: 1, kind: "browser", node_id: node.node_id, label: node.label, closed: true } };
          }
          const value = await files.preview({ scope, node_id: node.node_id });
          signal.throwIfAborted();
          if (value.node_id !== node.node_id || value.label !== node.label ||
              (value.kind !== (markdown ? "text" : "html") && value.kind !== "unsupported")) throw unavailable();
          if (value.kind==="text") {
            const {text,...metadata}=value;
            return { status:"ready",value:command.input.view==="source"
              ? {...metadata,view:"source",text}
              : {...metadata,kind:"markdown",view:"preview",markdown:text} };
          }
          return { status: "ready", value };
        }
        case "file-reference": {
          const value = await referenceFile(command.input, signal);
          return { status: "error" in value ? "failed" : "ready", value };
        }
        case "file-references": {
          // One host, one admission per item. Never replay earlier successful captures.
          const items = [];
          for (const {key,request} of command.input.items) {
            signal.throwIfAborted();
            let failed_stage = "acquire";
            try {
              const value = await referenceFile(request,signal,step=>{failed_stage=step;});
              items.push("error" in value ? { key, status: "failed", ...value } : {key,status:"ready",value,retryable:false});
            } catch (error) {
              signal.throwIfAborted();
              const code = error && typeof error==="object" && "code" in error ? error.code : undefined;
              if (code==="EXECUTION_BUSY") {
                items.push({key,status:"conflict",error:code,failed_stage,retryable:true,retry_after_ms:500,
                  busy_scope:request.kind==="pipeline"?"task":"session"});
              } else {
                const reason = error && typeof error==="object" && "reason" in error && error.reason==="FILE_CHANGED"
                  ? "FILE_CHANGED" : code==="REVISION_CONFLICT" || code==="IDENTITY_CONFLICT" ? code : code==="EACCES" || code==="EPERM" ? "SCOPE_DENIED" : "FILE_UNAVAILABLE";
                const retryable = reason==="FILE_UNAVAILABLE" && typeof code==="string" &&
                  ["EBUSY","EMFILE","ENFILE","ETIMEDOUT","EAGAIN","NATIVE_FS_GUARD_EXECUTION_LOST"].includes(code);
                items.push({key,status:"failed",error:reason,failed_stage,retryable,...(retryable && {retry_after_ms:1000})});
              }
            }
          }
          const status = items.some(item=>item.retryable) ? "pending" : items.some(item=>item.status==="failed") ? "failed" : "ready";
          return {status,value:{schema_version:1,items}};
        }
        case "artifacts": return { status: "ready", value: await listArtifacts(command.input, signal) };
        case "artifact-preview": return { status: "ready", value: await previewArtifact(command.input, signal) };
        case "export": return { status: "completed", value: await exportArtifact(command.input, signal) };
      }
    },
  };
}
