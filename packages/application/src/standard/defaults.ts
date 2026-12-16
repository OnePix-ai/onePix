import { defaultProductionPhasePolicy } from "../creation/production-phase-policy.js";
import { pipelineRecipeAvailable } from "../creation/pipeline-authoring.js";
import { templateBundleRefSchema, type TemplateBundleRef } from "@onepix/domain";

import {
  standardDraftInputSchema,
  standardInputSchema,
  type StandardDraftInputV2,
  type StandardInputV2,
} from "./contracts.js";
import { normalizeSpeechInput } from "../speech.js";

export const STANDARD_DEFAULT_TEMPLATE_ID = "onepix.1080x1920.image-default";

export interface CreateStandardInputOptions {
  readonly defaultTemplate: TemplateBundleRef;
}

interface StandardTemplateCandidate {
  readonly digest: string;
  readonly id: string;
  readonly version: string;
}

export function selectStandardDefaultTemplate<
  Candidate extends StandardTemplateCandidate,
>(candidates: readonly Candidate[]): Candidate | undefined {
  return candidates
    .filter((candidate) =>
      candidate.id === STANDARD_DEFAULT_TEMPLATE_ID &&
      templateBundleRefSchema.safeParse({
        digest: candidate.digest,
        id: candidate.id,
        version: candidate.version,
      }).success
    )
    .sort((left, right) =>
      compareVersions(right.version, left.version) ||
      compareText(right.digest, left.digest)
    )[0];
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
    Object.freeze(value);
  }
  return value;
}

/** Typed CLI requests and saved checkpoints may omit draft defaults. */
export function resolveStandardAuthoring(
  input: Pick<StandardDraftInputV2, "authoring" | "visual">,
): NonNullable<StandardDraftInputV2["authoring"]> {
  return input.authoring ?? {
    schema_version: 1,
    narration: true,
    visual_kind: "mode" in input.visual ? "graphic" : "image",
  };
}

export function createStandardInput(
  draftValue: unknown,
  options: CreateStandardInputOptions,
): StandardInputV2 {
  const defaultTemplate = templateBundleRefSchema.parse(options.defaultTemplate);
  const draft = standardDraftInputSchema.parse(draftValue);
  const music = draft.bgm?.music ?? null;
  const bgm = music === null
    ? { mode: "none" as const, music: null, volume: 0 }
    : {
      mode: draft.bgm?.mode ?? "loop" as const,
      music,
      volume: draft.bgm?.volume ?? 0.2,
    };
  const authoring = resolveStandardAuthoring(draft);
  const shared = {
    production_phase: draft.production_phase ?? defaultProductionPhasePolicy(),
    authoring: { ...authoring, ...(authoring.recipe || !draft.template || !pipelineRecipeAvailable(draft.template) ? {} : { recipe: { bundle: draft.template, parameters: draft.template_params ?? {} } }) },
    bgm,
    execution: { runninghub_concurrency: draft.execution?.runninghub_concurrency ?? 1 },
    schema_version: 2 as const,
    speech: authoring.narration ? normalizeSpeechInput(draft.speech!) : null,
    template: draft.template ?? defaultTemplate,
    template_params: draft.template_params ?? null,
    text: draft.text,
    text_selection: draft.text_selection,
    ...(draft.title === undefined ? {} : { title: draft.title }),
    video_fps: draft.video_fps ?? 30,
    visual: {
      ...(draft.visual ?? {}),
      max_prompt_words: draft.visual?.max_prompt_words ?? 60,
      min_prompt_words: draft.visual?.min_prompt_words ?? 30,
    },
  };
  const normalized = draft.mode === "generate"
    ? {
      ...shared,
      mode: "generate" as const,
      n_scenes: draft.n_scenes ?? 5,
      narration_max_words: draft.narration_max_words ?? 20,
      narration_min_words: draft.narration_min_words ?? 5,
    }
    : {
      ...shared,
      mode: "fixed" as const,
      split_mode: draft.split_mode ?? "paragraph",
    };
  return deepFreeze(standardInputSchema.parse(normalized));
}

function compareVersions(left: string, right: string): number {
  const leftVersion = parseVersion(left);
  const rightVersion = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    const compared = compareBigInt(
      leftVersion.core[index]!,
      rightVersion.core[index]!,
    );
    if (compared !== 0) return compared;
  }
  if (leftVersion.prerelease === undefined) {
    return rightVersion.prerelease === undefined ? 0 : 1;
  }
  if (rightVersion.prerelease === undefined) return -1;
  for (
    let index = 0;
    index < Math.max(
      leftVersion.prerelease.length,
      rightVersion.prerelease.length,
    );
    index += 1
  ) {
    const leftPart = leftVersion.prerelease[index];
    const rightPart = rightVersion.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumeric = /^[0-9]+$/u.test(leftPart);
    const rightNumeric = /^[0-9]+$/u.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const compared = compareBigInt(BigInt(leftPart), BigInt(rightPart));
      if (compared !== 0) return compared;
      continue;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    const compared = compareText(leftPart, rightPart);
    if (compared !== 0) return compared;
  }
  return 0;
}

function parseVersion(value: string): {
  readonly core: readonly [bigint, bigint, bigint];
  readonly prerelease?: readonly string[];
} {
  const prereleaseIndex = value.indexOf("-");
  const coreValue = prereleaseIndex === -1
    ? value
    : value.slice(0, prereleaseIndex);
  const prereleaseValue = prereleaseIndex === -1
    ? undefined
    : value.slice(prereleaseIndex + 1);
  const core = coreValue.split(".");
  if (
    core.length !== 3 ||
    core.some((part) => !/^[0-9]+$/u.test(part))
  ) {
    throw new TypeError("Template version is invalid");
  }
  return {
    core: [BigInt(core[0]!), BigInt(core[1]!), BigInt(core[2]!)],
    ...(prereleaseValue === undefined
      ? {}
      : { prerelease: prereleaseValue.split(".") }),
  };
}

function compareBigInt(left: bigint, right: bigint): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
