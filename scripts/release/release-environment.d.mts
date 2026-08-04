import type { ReleaseRuntimeTarget } from "./package-policy.mjs";

export function readPublicReleaseEnvironment(input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly target: ReleaseRuntimeTarget;
}): Readonly<Record<string, string>>;

export function redactReleaseText(
  source: string,
  environment: Readonly<Record<string, string | undefined>>,
): string;

export function assertReleaseObservationSafe<T>(observation: T): T;
