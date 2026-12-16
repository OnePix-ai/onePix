import { randomUUID } from "node:crypto";
import type { CliLibraryInput, CreationCliHost } from "@onepix/agent-execution";
import { ResourceOwnerError } from "@onepix/application";
import { isSettingsResourceMutation, type MaterialActionV1, type SettingsResourceAction, type TaskResourceInput } from "@onepix/contracts";
import { sameResourceScope, type ResourceScope } from "@onepix/domain";
import { readLibraryOperation } from "./internal/utility/resources/library-operation.js";
import type { DesktopTaskResourceService } from "./internal/utility/resources/task-selection-service.js";
import {
  readKnowledgeSource, readSkillArchive, writeSkillArchive, type createCliMaterialFiles,
} from "./cli-library-files.js";

export function libraryTarget(scope: ResourceScope) {
  return { kind: "workspace" as const, ...(scope.kind === "project" ? { project_id: scope.project_id } : {}) };
}

function fail(code: string, current?: unknown): never {
  throw Object.assign(Error("library_request_failed"), { code: code.toUpperCase(), current });
}

function readCurrent(action: SettingsResourceAction, scope: ResourceScope): SettingsResourceAction | undefined {
  if (action.kind === "material" && "version" in action.action) return { kind: "read_asset", version: action.action.version };
  if (action.kind === "set_default") return { kind: "get_default", resource_kind: action.resource_kind };
  if (!("id" in action)) return;
  const kind = "resource_kind" in action ? action.resource_kind : action.kind === "clone" ? action.source.kind
    : action.kind === "save_skill" ? "skill" : action.kind === "save_style" ? "style" : "knowledge";
  return { kind: "get", identity: { kind, scope, id: action.id } };
}

/** Resolve local file selections here. Only typed resource operations reach the shared service. */
export async function executeCliLibrary(
  input: CliLibraryInput, service: DesktopTaskResourceService, files: ReturnType<typeof createCliMaterialFiles>,
  signal: AbortSignal,
): ReturnType<CreationCliHost["execute"]> {
  if (input.library === "scopes") return { status: "ready", value: await files.scopes(signal) };
  if (input.library === "preview") return { status: "ready", value: await files.preview(input, signal) };
  if (input.library === "read-file") return { status: "ready", value: await files.readFile(input, signal) };
  const target = libraryTarget(input.scope);
  if (input.library === "operation") {
    const check = async () => {
      signal.throwIfAborted();
      if (!sameResourceScope(input.scope, await service.dependencies.resolve(target))) fail("scope_denied");
    };
    try {
      await check();
      const value = await readLibraryOperation(await service.dependencies.sources(), {
        actor: "user", task_scope: input.scope, allow_global: true,
        operation_id: input.operation_id, timestamp: new Date().toISOString(),
      }, input.resource_kind, check);
      await check();
      return { status: value.status === "pending" ? "pending" : "ready", value };
    } catch (error) {
      if (error instanceof ResourceOwnerError) fail(error.failure.code);
      if (error instanceof Error && ["scope_denied", "task_resource_project_missing"].includes(error.message)) fail("scope_denied");
      fail("recovery_required");
    }
  }
  const operation = "operation_id" in input && input.operation_id ? input.operation_id : undefined;
  let request: TaskResourceInput;
  switch (input.library) {
    case "knowledge-import":
      request = { kind: "import", target, collection_ref: input.collection_ref, source: await readKnowledgeSource(input.path, signal) };
      break;
    case "skill-import":
      request = { kind: "import_skill", target, base64: await readSkillArchive(input.path, signal) };
      break;
    case "skill-export":
      request = { kind: "export_skill", target, ref: input.ref };
      break;
    case "asset-file": {
      const { name, description, operation_id, version } = input;
      const { handle } = await files.pick(input, signal);
      const action: MaterialActionV1 = version
        ? { kind: "edit", name, description, operation_id, version, replacement_import: handle }
        : { kind: "import", name, description, operation_id, handle };
      request = { kind: "settings", target, action: { kind: "material", action } };
      break;
    }
    case "material":
      request = { kind: "settings", target, action: { kind: "material", action: input.action } };
      break;
    case "settings":
      request = { kind: "settings", target, action: input.action };
      break;
  }
  const material = request.kind === "settings" && request.action.kind === "material" ? request.action.action : undefined;
  const operationId = material && "operation_id" in material
    ? "resource_operation_" + material.operation_id : operation ?? "resource_operation_" + randomUUID().replaceAll("-", "");
  const result = await service.invoke(request, operationId, signal);
  const current = async () => {
    if (request.kind !== "settings") return;
    const action = readCurrent(request.action, input.scope);
    if (!action) return;
    const latest = await service.invoke({ kind: "settings", target, action }, "resource_operation_" + randomUUID().replaceAll("-", ""), signal);
    if (latest.kind !== "settings") return;
    const value = latest.value;
    if (value.kind === "get" && value.descriptor) return { ref: value.descriptor.ref, state_revision: value.descriptor.state_revision };
    if (value.kind === "read_asset") return { version: value.current_version };
    if (value.kind === "get_default") return { binding: value.binding };
  };
  // A failed observation must not turn a known conflict into an unknown write.
  if ((result.kind === "error" && result.code === "revision_conflict") ||
      (result.kind === "settings" && result.value.kind === "material" && result.value.value.kind === "rejected" &&
        result.value.value.reason === "revision_conflict")) fail("revision_conflict", await current().catch(() => undefined));
  if (result.kind === "error") fail(result.code);
  if (result.kind === "export_skill") {
    if (input.library !== "skill-export") fail("recovery_required");
    const receipt = await writeSkillArchive(input.path, result.base64, signal);
    return { status: "completed", value: { name: result.name, ...receipt } };
  }
  if (result.kind !== "settings") return { status: "completed", value: result };
  const value = result.value.kind === "material" ? result.value.value : result.value;
  if (value.kind === "rejected") fail(value.reason);
  if (value.kind === "impact" && material?.kind === "delete") return { status: "failed", value };
  if (value.kind === "system_preparation") return { status: value.state, value };
  if (value.kind === "pending" || (value.kind === "mutation" && value.outcome.settlement === "pending")) {
    return { status: "pending", value };
  }
  if (value.kind === "mutation") {
    const { settlement, completion_receipt: completion } = value.outcome;
    if (settlement === "superseded") return { status: "failed", value };
    if (completion && "validation" in completion.result) {
      const state = completion.action === "validate" ? completion.result.validation : completion.result.projection;
      if (state === "pending" || state === "failed") return { status: state, value };
    }
  }
  const write = request.kind === "settings" && (isSettingsResourceMutation(request.action) || request.action.kind === "cancel_effect");
  return { status: write ? "completed" : "ready", value };
}
