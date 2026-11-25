import type { ModelCapabilityReason, TextExecutionConfigV1 } from "@onepix/model-ports";
import type { ProviderModelCapabilityProbeResultV1 } from "@onepix/contracts";
import { useEffect, useRef, useState } from "react";
import type { OnePixApi } from "../../../preload/api.js";

export type PlanningVerificationApi = Pick<OnePixApi["providers"], "probeModelCapabilities">;
type Selection = { readonly profile_id: string; readonly model_id: string };
type Capability = "unknown" | "supported" | "unsupported";
export type PlanningVerificationState = {
  readonly phase: "checking" | "failed" | "unsupported" | "ready";
  readonly reason?: ModelCapabilityReason;
};
const inflight = new WeakMap<PlanningVerificationApi, Map<string, Promise<ProviderModelCapabilityProbeResultV1>>>();

// StrictMode and simultaneous surfaces share a request. Durable evidence is owned
// by Main, where it is checked against the current execution fingerprint.
function probe(api: PlanningVerificationApi, selection: Selection, reuse: boolean, key: string, verifyImages: boolean, executionConfig?: TextExecutionConfigV1) {
  let requests = inflight.get(api);
  if (!requests) { requests = new Map(); inflight.set(api, requests); }
  const existing = requests.get(key);
  if (existing) return existing;
  const pending = Promise.resolve().then(() => api.probeModelCapabilities({
    schema_version: 1, profile_id: selection.profile_id, model_id: selection.model_id,
    ...(executionConfig === undefined ? {} : { execution_config: executionConfig }),
    ...(reuse ? { reuse_verified: true as const } : {}),
    probe_authorization: { allow_unknown_cost: true, max_calls: verifyImages ? 2 : 1 },
  })).then(result => {
    if (result.profile_id !== selection.profile_id || result.model_id !== selection.model_id) {
      throw Error("planning_verification_selection_mismatch");
    }
    return result;
  });
  requests.set(key, pending);
  void pending.finally(() => { if (requests!.get(key) === pending) requests!.delete(key); }).catch(() => undefined);
  return pending;
}

export function usePlanningModelVerification({ api, selection, capability = "unknown", imageCapability, rejectionReason, bindingKey, executionConfig, disabled = false, onVerified }: {
  readonly api?: PlanningVerificationApi | undefined;
  readonly selection?: Selection | undefined;
  readonly capability?: Capability | undefined;
  readonly imageCapability?: Capability | undefined;
  readonly rejectionReason?: ModelCapabilityReason | undefined;
  readonly bindingKey?: string | undefined;
  readonly executionConfig?: TextExecutionConfigV1 | undefined;
  readonly disabled?: boolean;
  readonly onVerified?: (() => void | Promise<void>) | undefined;
}): { readonly status: PlanningVerificationState | undefined; readonly retry: () => void } {
  const key = selection ? JSON.stringify([selection.profile_id, selection.model_id, bindingKey ?? null, bindingKey === undefined ? executionConfig ?? null : null]) : "";
  const [attempt, setAttempt] = useState({ key: "", number: 0 });
  const consumed = useRef(0);
  const [result, setResult] = useState<{ key: string; capability: Capability; status: PlanningVerificationState }>();
  const refreshed = useRef(onVerified);
  refreshed.current = onVerified;
  const mounted = useRef(false);
  const context = useRef({ api, key, capability });
  context.current = { api, key, capability };
  const observed = useRef(context.current);
  const attempted = useRef(false);
  const sequence = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const previous = observed.current;
    if (previous.api !== api || previous.key !== key || previous.capability !== capability) {
      attempted.current = false;
      sequence.current += 1;
      observed.current = { api, key, capability };
    }
    const manual = attempt.key === key && attempt.number !== consumed.current;
    consumed.current = attempt.number;
    const verifyImages = imageCapability !== undefined &&
      (executionConfig === undefined || executionConfig.protocol === "chat-completions" && executionConfig.response_format === "json");
    const imageOnly = !manual && capability === "supported" && verifyImages && imageCapability === "unknown";
    if (!api || !key || disabled || (!manual && (attempted.current || capability !== "unknown" && !imageOnly))) return;
    attempted.current = true;
    const requestSequence = ++sequence.current;
    const live = () => mounted.current && sequence.current === requestSequence &&
      context.current.api === api && context.current.key === key && context.current.capability === capability;
    const [profile_id, model_id] = JSON.parse(key) as [string, string, string | null];
    if (!imageOnly) setResult({ key, capability, status: { phase: "checking" } });
    void probe(api, { profile_id, model_id }, !manual, key, verifyImages, executionConfig).then(async value => {
      if (!live()) return;
      const matches = bindingKey === undefined || value.observation.execution_fingerprint === bindingKey;
      if (value.observation.state !== "unknown" ||
          value.vision_observation && value.vision_observation.state !== "unknown" || !matches) await refreshed.current?.();
      if (!live() || imageOnly) return;
      setResult({ key, capability, status: {
        phase: !matches ? "failed" : value.observation.state === "supported" ? "ready"
          : value.observation.state === "unsupported" ? "unsupported" : "failed",
        reason: matches ? value.observation.reason : "request-failed",
      } });
    }).catch(() => {
      if (live() && !imageOnly) setResult({ key, capability, status: { phase: "failed", reason: "request-failed" } });
    });
    // Busy controls do not cancel an already authorized call or silently retry
    // it on reenable. Only a new selection/binding/capability or Retry can do so.
  }, [api, key, capability, imageCapability, bindingKey, disabled, attempt]);
  const status = result?.key === key && result.capability === capability && result.status.phase !== "ready" ? result.status
    : capability === "unsupported" ? { phase: "unsupported" as const, ...(rejectionReason === undefined ? {} : { reason: rejectionReason }) } : undefined;
  return { status, retry: () => setAttempt(current => ({ key, number: current.number + 1 })) };
}
