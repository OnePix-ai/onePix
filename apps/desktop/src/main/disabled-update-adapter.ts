import type { UpdateAdapter } from "./update-coordinator.js";
import { UpdateAdapterFailure } from "./update-coordinator.js";

export type UpdateFixtureMode = "disabled" | "none";
export type UpdateSignaturePolicy = "protected" | "unsigned";

export interface DesktopUpdateAdapterPolicy {
  readonly createEnabled: () => UpdateAdapter;
  readonly createPrivatePreview?: () => UpdateAdapter;
  readonly fixtureMode: UpdateFixtureMode;
  readonly isPackaged: boolean;
  readonly signaturePolicy: UpdateSignaturePolicy;
}

function unavailable(): UpdateAdapterFailure {
  return new UpdateAdapterFailure("UNAVAILABLE", false);
}

export class DisabledUpdateAdapter implements UpdateAdapter {
  check(): Promise<never> {
    return Promise.reject(unavailable());
  }

  download(_version: string): Promise<never> {
    return Promise.reject(unavailable());
  }

  install(): Promise<never> {
    return Promise.reject(unavailable());
  }

  subscribe(): () => void {
    return () => undefined;
  }

  dispose(): Promise<void> {
    return Promise.resolve();
  }
}

export function selectDesktopUpdateAdapter(
  policy: DesktopUpdateAdapterPolicy,
): UpdateAdapter {
  if (!policy.isPackaged || policy.fixtureMode === "disabled") {
    return new DisabledUpdateAdapter();
  }
  if (policy.signaturePolicy === "protected") return policy.createEnabled();
  return policy.createPrivatePreview?.() ?? new DisabledUpdateAdapter();
}
