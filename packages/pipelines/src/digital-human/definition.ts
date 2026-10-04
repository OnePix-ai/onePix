import {
  digitalHumanInputSchema,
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
  digitalHumanContextSchema,
  digitalHumanOutputSchema,
  type DigitalHumanContextV1,
  type DigitalHumanInput,
  type DigitalHumanOutputV1,
} from "./contracts.js";
import type { DigitalHumanServices } from "./services.js";
import {
  composeDigitalHumanPresenter,
  finalizeDigitalHuman,
  generateDigitalHumanTalkingVideo,
  resolveDigitalHumanScript,
  setupDigitalHumanEnvironment,
  synthesizeDigitalHumanSpeech,
} from "./steps/index.js";
import {
  deepFreezeDigitalHuman,
  digitalHumanFinalizationFailure,
  parseDigitalHumanFinalizedContext,
} from "./steps/state.js";

type DigitalHumanJsonContext = DigitalHumanContextV1 & JsonObject;
type DigitalHumanJsonOutput = DigitalHumanOutputV1 & JsonObject;
type RunnerDigitalHumanDefinition = PipelineDefinition<
  DigitalHumanInput,
  DigitalHumanJsonContext,
  DigitalHumanJsonOutput,
  DigitalHumanServices
>;

function jsonContext(value: unknown): DigitalHumanJsonContext {
  return digitalHumanContextSchema.parse(value) as DigitalHumanJsonContext;
}

function jsonOutput(value: unknown): DigitalHumanJsonOutput {
  return digitalHumanOutputSchema.parse(value) as DigitalHumanJsonOutput;
}

function createInitialContext(
  inputValue: DigitalHumanInput,
  taskId: DigitalHumanContextV1["task_id"],
  providerSnapshot: StandardProviderSnapshotTrace | null,
): DigitalHumanJsonContext {
  const input = digitalHumanInputSchema.parse(inputValue);
  return jsonContext(deepFreezeDigitalHuman({
    final_probe: null,
    input,
    intended: null,
    narration: null,
    presenter: null,
    progress: { completed_work: 0, total_work: 100 },
    provider_snapshot: providerSnapshot,
    resolved_script: null,
    schema_version: 1,
    task_id: taskId,
    video: null,
    warnings: [],
    workspace_path: `workspaces/${taskId}`,
  }));
}

function buildOutput(contextValue: unknown): DigitalHumanOutputV1 {
  const parsed = digitalHumanContextSchema.safeParse(contextValue);
  if (!parsed.success) throw digitalHumanFinalizationFailure;
  const context = parseDigitalHumanFinalizedContext(parsed.data, {
    taskId: parsed.data.task_id,
  });
  return digitalHumanOutputSchema.parse({
    final_video: context.video,
    mode: context.input.mode,
    narration: context.narration,
    pipeline: { id: "digital-human", version: "1.0.0" },
    presenter: context.presenter,
    resolved_script: context.resolved_script,
    schema_version: 1,
    task_id: context.task_id,
    warnings: context.warnings,
  });
}

function step(
  value: PipelineStep<DigitalHumanJsonContext, DigitalHumanServices>,
): PipelineStep<DigitalHumanJsonContext, DigitalHumanServices> {
  return Object.freeze(value);
}

const setupEnvironmentStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await setupDigitalHumanEnvironment(
      context,
      services,
      signal,
      runtime,
    )),
  id: "setup_environment",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const resolveScriptStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await resolveDigitalHumanScript(
      context,
      services,
      signal,
      runtime,
    )),
  id: "resolve_script",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const composePresenterStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await composeDigitalHumanPresenter(
      context,
      services,
      signal,
      runtime,
    )),
  id: "compose_presenter",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const synthesizeSpeechStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await synthesizeDigitalHumanSpeech(
      context,
      services,
      signal,
      runtime,
    )),
  id: "synthesize_speech",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const generateTalkingVideoStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await generateDigitalHumanTalkingVideo(
      context,
      services,
      signal,
      runtime,
    )),
  id: "generate_talking_video",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

const finalizeStep = step({
  execute: async (context, services, signal, runtime) =>
    jsonContext(await finalizeDigitalHuman(
      context,
      services,
      signal,
      runtime,
    )),
  id: "finalize",
  retryPolicy: defaultRetryPolicy,
  version: "1.0.0",
});

async function buildDigitalHumanResult(
  context: DigitalHumanJsonContext,
): Promise<DigitalHumanJsonOutput>;
async function buildDigitalHumanResult(
  context: DigitalHumanContextV1,
): Promise<DigitalHumanOutputV1>;
async function buildDigitalHumanResult(
  context: DigitalHumanContextV1,
): Promise<DigitalHumanJsonOutput> {
  return jsonOutput(buildOutput(context));
}

export interface DigitalHumanDefinitionOptions {
  readonly provider_snapshot: StandardProviderSnapshotTrace;
  readonly recover_legacy_input?: LegacyInputRecovery<DigitalHumanInput> | undefined;
}

export type DigitalHumanDefinition = Omit<
  RunnerDigitalHumanDefinition,
  "buildResult" | "createContext"
> & {
  readonly buildResult: typeof buildDigitalHumanResult;
  readonly createContext: (
    input: DigitalHumanInput,
    runtime: PipelineRuntime,
  ) => Promise<DigitalHumanJsonContext>;
};

export function createDigitalHumanDefinition(
  options?: DigitalHumanDefinitionOptions,
): DigitalHumanDefinition {
  const providerSnapshot = options === undefined
    || options.provider_snapshot === undefined
    ? null
    : standardProviderSnapshotTraceSchema.parse(options.provider_snapshot);
  const recoverLegacyInput = options?.recover_legacy_input;
  if (recoverLegacyInput !== undefined && providerSnapshot === null) {
    throw new TypeError(
      "Digital Human V1 recovery requires a retained Provider snapshot",
    );
  }
  const contextSchema = Object.freeze({
    parse(value: unknown): DigitalHumanJsonContext {
      const context = jsonContext(recoverLegacyCheckpointContext(
        value,
        digitalHumanContextSchema,
        recoverLegacyInput,
      ));
      const actual = context.provider_snapshot;
      const matches = providerSnapshot === null
        ? actual === null
        : actual !== null &&
          actual.provider_snapshot_id === providerSnapshot.provider_snapshot_id &&
          actual.provider_snapshot_sha256 === providerSnapshot.provider_snapshot_sha256;
      if (!matches) {
        throw new Error("Digital Human checkpoint Provider snapshot does not match definition");
      }
      return context;
    },
  });
  return Object.freeze({
    buildResult: buildDigitalHumanResult,
    contextSchema,
    createContext: async (input, runtime) =>
      createInitialContext(input, runtime.taskId, providerSnapshot),
    id: "digital-human",
    inputSchema: digitalHumanInputSchema,
    outputSchema: Object.freeze({ parse: jsonOutput }),
    projectCheckpointContext: projectV1InputCheckpointContext,
    steps: Object.freeze([
      setupEnvironmentStep,
      resolveScriptStep,
      composePresenterStep,
      synthesizeSpeechStep,
      generateTalkingVideoStep,
      finalizeStep,
    ]),
    version: "1.0.0",
  } satisfies RunnerDigitalHumanDefinition);
}
