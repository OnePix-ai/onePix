import { AsyncLocalStorage } from "node:async_hooks";
import { createCreationCompositionDefinition, isCreationCompositionPipeline, type CreationCompositionPipelinePort } from "@onepix/pipelines/creation-composition";
import type { PipelineCheckpointV1, TaskRunV1 } from "@onepix/domain";
import type { UtilityLocalPipelineTask } from "../runtime.js";
import type { DesktopCreationTaskInitializer } from "../task-session/creation-task-initializer.js";

export function isStoppedCompositionRun(run: TaskRunV1): run is TaskRunV1 & {status: "failed" | "interrupted"} {
  if (run.origin?.kind !== "creation" || !isCreationCompositionPipeline(run.pipeline_id, run.pipeline_version)) return false;
  return run.status === "failed" && run.error?.code === "WORKFLOW_FAILED" && !run.error.retryable ||
    run.status === "interrupted" && (!run.error || run.error.code === "TASK_INTERRUPTED" && run.error.retryable);
}

export function createCreationCompositionLocalFactory(options: { port: () => CreationCompositionPipelinePort | undefined; initializer: DesktopCreationTaskInitializer }) {
  const finalized = new AsyncLocalStorage<PipelineCheckpointV1>();
  const owned = () => {
    const port = options.port();
    if (!port) throw Error("Creation composition host assembly is unavailable");
    return port;
  };
  const production = (taskId: string) => {
    if (finalized.getStore()?.task_id === taskId) throw Error("Finalized composition cannot restart production");
    return owned();
  };
  const composition: CreationCompositionPipelinePort = {
    admit: (request, signal) => production(request.task_id).admit(request, signal),
    reconcile: (request, signal) => production(request.task_id).reconcile(request, signal),
    finalize: (request, signal) => production(request.task_id).finalize(request, signal),
  };
  const task: UtilityLocalPipelineTask = {
    definition: createCreationCompositionDefinition(),
    services: { composition },
    recover: (run, request, signal) => options.initializer.recover(run, request, signal, composition, finalized.getStore()?.task_id === run.task_id ? finalized.getStore() : undefined),
  };
  return {
    create: (id: string, version: string) => isCreationCompositionPipeline(id, version) ? task : undefined,
    replayFinalized: (checkpoint: PipelineCheckpointV1, resume: () => Promise<void>) => finalized.run(checkpoint, resume),
  };
}
