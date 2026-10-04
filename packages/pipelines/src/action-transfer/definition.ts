import {
  actionTransferInputSchema,
  type JsonObject,
  type PipelineDefinition,
  type PipelineRuntime,
  type PipelineStep,
} from "@onepix/application";

import { defaultRetryPolicy } from "../retry.js";
import {
  projectV1InputCheckpointContext,
  recoverLegacyCheckpointContext,
  type LegacyInputRecovery,
} from "../checkpoint-compatibility.js";
import {
  standardProviderSnapshotTraceSchema,
  type StandardProviderSnapshotTrace,
} from "../standard/contracts.js";
import {
  actionTransferContextSchema,
  actionTransferOutputSchema,
  type ActionTransferContextV1,
  type ActionTransferInput,
  type ActionTransferOutputV1,
} from "./contracts.js";
import { actionTransferProgress } from "./progress.js";
import type { ActionTransferServices } from "./services.js";
import {
  finalizeActionTransfer,
  generateActionTransferVideo,
  resolveActionTransferCapability,
  setupActionTransferEnvironment,
  verifyAndPublishActionTransfer,
} from "./steps/index.js";
import {
  actionTransferFinalizationFailure,
  deepFreezeActionTransfer,
  parseActionTransferFinalizedContext,
} from "./steps/state.js";

type ActionTransferJsonContext = ActionTransferContextV1 & JsonObject;
type ActionTransferJsonOutput = ActionTransferOutputV1 & JsonObject;
type RunnerActionTransferDefinition = PipelineDefinition<
  ActionTransferInput,
  ActionTransferJsonContext,
  ActionTransferJsonOutput,
  ActionTransferServices
>;

function jsonContext(value: unknown): ActionTransferJsonContext {
  return deepFreezeActionTransfer(
    actionTransferContextSchema.parse(value),
  ) as ActionTransferJsonContext;
}

function jsonOutput(value: unknown): ActionTransferJsonOutput {
  return deepFreezeActionTransfer(
    actionTransferOutputSchema.parse(value),
  ) as ActionTransferJsonOutput;
}

function createInitialContext(
  inputValue: ActionTransferInput,
  taskId: ActionTransferContextV1["task_id"],
  providerSnapshot: StandardProviderSnapshotTrace | null,
): ActionTransferJsonContext {
  const input = actionTransferInputSchema.parse(inputValue);
  return jsonContext(deepFreezeActionTransfer({
    candidate: null,
    final_video: null,
    input,
    intended: null,
    progress: actionTransferProgress(0),
    provider_snapshot: providerSnapshot,
    reference_window_seconds: null,
    resolved_capability: null,
    schema_version: 1,
    task_id: taskId,
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  }));
}

function buildOutput(contextValue: unknown): ActionTransferOutputV1 {
  const parsed = actionTransferContextSchema.safeParse(contextValue);
  if (!parsed.success) throw actionTransferFinalizationFailure;
  const context = parseActionTransferFinalizedContext(parsed.data, {
    taskId: parsed.data.task_id,
  });
  return actionTransferOutputSchema.parse({
    character_image: context.input.character_image,
    final_video: context.final_video,
    pipeline: { id: "action-transfer", version: "1.0.0" },
    prompt: context.input.prompt,
    provider_duration_seconds:
      context.resolved_capability.provider_duration_seconds,
    reference_video: context.input.reference_video,
    reference_window_seconds: context.reference_window_seconds,
    schema_version: 1,
    selection: context.resolved_capability.selection,
    source: context.resolved_capability.source,
    task_id: context.task_id,
    warnings: context.warnings,
  });
}

function step(
  value: PipelineStep<ActionTransferJsonContext, ActionTransferServices>,
): PipelineStep<ActionTransferJsonContext, ActionTransferServices> {
  return Object.freeze(value);
}

const setupEnvironmentStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await setupActionTransferEnvironment(
      context,
      services,
      signal,
      runtime,
    )),
  id: "setup_environment",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const resolveCapabilityStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await resolveActionTransferCapability(
      context,
      services,
      signal,
      runtime,
    )),
  id: "resolve_capability",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const generateVideoStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await generateActionTransferVideo(
      context,
      services,
      signal,
      runtime,
    )),
  id: "generate_video",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const verifyAndPublishStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await verifyAndPublishActionTransfer(
      context,
      services,
      signal,
      runtime,
    )),
  id: "verify_and_publish",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const finalizeStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await finalizeActionTransfer(
      context,
      services,
      signal,
      runtime,
    )),
  id: "finalize",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

async function buildActionTransferResult(
  context: ActionTransferJsonContext,
): Promise<ActionTransferJsonOutput>;
async function buildActionTransferResult(
  context: ActionTransferContextV1,
): Promise<ActionTransferOutputV1>;
async function buildActionTransferResult(
  context: ActionTransferContextV1,
): Promise<ActionTransferJsonOutput> {
  return jsonOutput(buildOutput(context));
}

export interface ActionTransferDefinitionOptions {
  readonly provider_snapshot: StandardProviderSnapshotTrace;
  readonly recover_legacy_input?: LegacyInputRecovery<ActionTransferInput> | undefined;
}

export type ActionTransferDefinition = Omit<
  RunnerActionTransferDefinition,
  "buildResult" | "createContext"
> & {
  readonly buildResult: typeof buildActionTransferResult;
  readonly createContext: (
    input: ActionTransferInput,
    runtime: PipelineRuntime,
  ) => Promise<ActionTransferJsonContext>;
};

export function createActionTransferDefinition(
  options?: ActionTransferDefinitionOptions,
): ActionTransferDefinition {
  const providerSnapshot = options === undefined
    || options.provider_snapshot === undefined
    ? null
    : standardProviderSnapshotTraceSchema.parse(options.provider_snapshot);
  const recoverLegacyInput = options?.recover_legacy_input;
  if (recoverLegacyInput !== undefined && providerSnapshot === null) {
    throw new TypeError(
      "Action Transfer V1 recovery requires a retained Provider snapshot",
    );
  }
  const contextSchema = Object.freeze({
    parse(value: unknown): ActionTransferJsonContext {
      const context = jsonContext(recoverLegacyCheckpointContext(
        value,
        actionTransferContextSchema,
        recoverLegacyInput,
      ));
      const actual = context.provider_snapshot;
      const matches = providerSnapshot === null
        ? actual === null
        : actual !== null &&
          actual.provider_snapshot_id === providerSnapshot.provider_snapshot_id &&
          actual.provider_snapshot_sha256 === providerSnapshot.provider_snapshot_sha256;
      if (!matches) {
        throw new Error(
          "Action Transfer checkpoint Provider snapshot does not match definition",
        );
      }
      return context;
    },
  });
  return Object.freeze({
    buildResult: buildActionTransferResult,
    contextSchema,
    createContext: async (input, runtime) =>
      createInitialContext(input, runtime.taskId, providerSnapshot),
    id: "action-transfer",
    inputSchema: actionTransferInputSchema,
    outputSchema: Object.freeze({ parse: jsonOutput }),
    projectCheckpointContext: projectV1InputCheckpointContext,
    steps: Object.freeze([
      setupEnvironmentStep,
      resolveCapabilityStep,
      generateVideoStep,
      verifyAndPublishStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  } satisfies RunnerActionTransferDefinition);
}
