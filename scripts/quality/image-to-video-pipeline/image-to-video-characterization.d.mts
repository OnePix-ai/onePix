export interface ImageToVideoSecurityDifference {
  readonly id: string;
  readonly pointer: string;
  readonly legacy: string;
  readonly typescript: string;
}

export interface ImageToVideoCharacterizationAudit {
  network_calls: number;
  paid_provider_calls: number;
  video_generate: {
    capability: string;
    operation: string;
    resource_ids: string[];
    selection: { model_id: string; provider_id: string; workflow_id?: string };
  };
}

export interface ImageToVideoCharacterizationRun {
  readonly audit: ImageToVideoCharacterizationAudit;
  readonly implementation: "legacy" | "typescript";
  readonly input: {
    image_count: number;
    images: string[];
    prompt: string;
    selection: Record<string, string>;
  };
  readonly output: Record<string, unknown>;
  readonly scenario_id: string;
  readonly schema_version: 1;
  readonly security_model: Record<string, string>;
  readonly trace: readonly { readonly operations: readonly string[]; readonly stage: string }[];
}

export interface ComparedImageToVideoCharacterization
extends Omit<ImageToVideoCharacterizationRun, "implementation" | "security_model"> {
  readonly security_differences: readonly ImageToVideoSecurityDifference[];
}

export interface ImageToVideoCharacterizationManifest {
  readonly network_calls: 0;
  readonly paid_provider_calls: 0;
  readonly pipeline: string;
  readonly scenarios: readonly {
    readonly id: string;
    readonly input: { readonly path: string; readonly sha256: string };
    readonly output: { readonly path: string; readonly sha256: string };
    readonly runs: {
      readonly legacy: { readonly repeat_sha256: string };
      readonly typescript: { readonly repeat_sha256: string };
    };
  }[];
  readonly schema_version: 1;
  readonly security_differences: { readonly path: string; readonly sha256: string };
}

export const IMAGE_TO_VIDEO_SCENARIO_IDS: readonly string[];
export const INTENTIONAL_IMAGE_TO_VIDEO_SECURITY_DIFFERENCES:
  readonly ImageToVideoSecurityDifference[];
export function canonicalImageToVideoCharacterizationJson(value: unknown): string;
export function assertRepeatedImageToVideoCharacterization(
  implementation: string,
  first: Buffer,
  second: Buffer,
): string;
export function compareImageToVideoCharacterizations(
  legacy: ImageToVideoCharacterizationRun,
  typescript: ImageToVideoCharacterizationRun,
): ComparedImageToVideoCharacterization;
export function createImageToVideoCharacterizationGolden(options: {
  readonly scenarios: readonly {
    readonly compared: ComparedImageToVideoCharacterization;
    readonly inputBytes: Buffer;
    readonly legacyRepeatSha256: string;
    readonly typescriptRepeatSha256: string;
  }[];
}): {
  readonly files: Readonly<Record<string, Buffer>>;
  readonly manifest: ImageToVideoCharacterizationManifest;
};
