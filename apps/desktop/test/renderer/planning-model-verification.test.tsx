// @vitest-environment happy-dom
import { StrictMode } from "react";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProviderModelCapabilityProbeResultV1 } from "@onepix/contracts";
import { usePlanningModelVerification, type PlanningVerificationApi } from "../../src/renderer/src/hooks/usePlanningModelVerification.js";
import { PlanningVerificationStatus } from "../../src/renderer/src/features/settings/PlanningVerificationStatus.js";

afterEach(cleanup);
it.each([
  ["parameter-rejected", "The provider rejected a request parameter for this model."],
  ["model-unavailable", "Check the model ID and whether this API key has access to it."],
  ["network-unavailable", "Check the network connection and the provider’s proxy settings, then retry."],
] as const)("shows a specific verification message for %s", (reason, message) => {
  const { getByRole } = render(<PlanningVerificationStatus status={{ phase: "failed", reason }} />);
  expect(getByRole("alert").textContent).toContain(message);
});
const selection = { profile_id: `provider_profile_${"a".repeat(26)}`, model_id: "future-model" };
function response(state: "supported" | "unsupported" | "unknown", model = selection.model_id): ProviderModelCapabilityProbeResultV1 {
  return { schema_version: 1, profile_id: selection.profile_id, model_id: model,
    snapshot_id: `provider_snapshot_${"a".repeat(64)}`,
    observation: { schema_version: 1, feature: "json_object", source: "probe", state,
      execution_fingerprint: "a".repeat(64), observed_at: "2026-10-23T00:00:00.000Z",
      reason: state === "unknown" ? "timeout" : state === "supported" ? "verified-json-object" : "unsupported-response-format" } };
}

it("shares a single in-flight request across StrictMode and simultaneous selectors", async () => {
  const pending = Promise.withResolvers<ProviderModelCapabilityProbeResultV1>();
  const call = vi.fn(() => pending.promise), refreshed = vi.fn();
  const api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { result } = renderHook(() => [
    usePlanningModelVerification({ api, selection, onVerified: refreshed }),
    usePlanningModelVerification({ api, selection, onVerified: refreshed }),
  ], { wrapper: StrictMode });
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(result.current[0]!.status?.phase).toBe("checking");
  await act(async () => { pending.resolve(response("supported")); await pending.promise; });
  await waitFor(() => expect(result.current[0]!.status).toBeUndefined());
  expect(call).toHaveBeenCalledOnce();
});

it("does not call a proven or unsupported model automatically, but permits explicit rechecking", async () => {
  const call = vi.fn(async (_request: Parameters<PlanningVerificationApi["probeModelCapabilities"]>[0]) => response("supported"));
  const api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { result, rerender } = renderHook(({ capability }: { capability: "supported" | "unsupported" }) =>
    usePlanningModelVerification({ api, selection, capability }), { initialProps: { capability: "supported" } });
  expect(call).not.toHaveBeenCalled();
  rerender({ capability: "unsupported" });
  expect(result.current.status?.phase).toBe("unsupported");
  expect(call).not.toHaveBeenCalled();
  act(() => result.current.retry());
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(call.mock.calls[0]![0]).not.toHaveProperty("reuse_verified");
});

it("keeps transient failure retryable without repeatedly issuing paid requests", async () => {
  const call = vi.fn(async () => response("unknown"));
  const api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { result, rerender } = renderHook(() => usePlanningModelVerification({ api, selection }));
  await waitFor(() => expect(result.current.status).toEqual({ phase: "failed", reason: "timeout" }));
  rerender(); rerender();
  expect(call).toHaveBeenCalledOnce();
  act(() => result.current.retry());
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.status?.phase).toBe("failed"));
});

it("ignores late results after selecting a different model", async () => {
  const first = Promise.withResolvers<ProviderModelCapabilityProbeResultV1>();
  const second = Promise.withResolvers<ProviderModelCapabilityProbeResultV1>();
  const call = vi.fn((request: Parameters<PlanningVerificationApi["probeModelCapabilities"]>[0]) => request.model_id === "future-model" ? first.promise : second.promise);
  const api: PlanningVerificationApi = { probeModelCapabilities: call }, refreshed = vi.fn();
  const { result, rerender } = renderHook(({ model }) => usePlanningModelVerification({ api, selection: { ...selection, model_id: model }, onVerified: refreshed }), { initialProps: { model: "future-model" } });
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  rerender({ model: "new-model" });
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  await act(async () => { first.resolve(response("unsupported")); await first.promise; });
  expect(result.current.status?.phase).toBe("checking");
  expect(refreshed).not.toHaveBeenCalled();
  await act(async () => { second.resolve(response("supported", "new-model")); await second.promise; });
  await waitFor(() => expect(result.current.status).toBeUndefined());
});

it("checks only once the selector is available and rechecks invalidated evidence", async () => {
  const call = vi.fn(async (_request: Parameters<PlanningVerificationApi["probeModelCapabilities"]>[0]) => response("supported"));
  const api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { rerender } = renderHook(({ disabled, capability }: { disabled: boolean; capability: "unknown" | "supported" }) =>
    usePlanningModelVerification({ api, selection, disabled, capability }), { initialProps: { disabled: true, capability: "unknown" } });
  expect(call).not.toHaveBeenCalled();
  rerender({ disabled: false, capability: "unknown" });
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  rerender({ disabled: false, capability: "supported" });
  rerender({ disabled: false, capability: "unknown" });
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
});

it("replaces an in-flight local status when native evidence arrives from another surface", async () => {
  const pending = Promise.withResolvers<ProviderModelCapabilityProbeResultV1>();
  const api: PlanningVerificationApi = { probeModelCapabilities: vi.fn(() => pending.promise) };
  const { result, rerender } = renderHook(({ capability }: { capability: "unknown" | "supported" | "unsupported" }) =>
    usePlanningModelVerification({ api, selection, capability }), { initialProps: { capability: "unknown" } });
  await waitFor(() => expect(result.current.status?.phase).toBe("checking"));
  rerender({ capability: "unsupported" });
  expect(result.current.status?.phase).toBe("unsupported");
  rerender({ capability: "supported" });
  expect(result.current.status).toBeUndefined();
  await act(async () => { pending.resolve(response("unknown")); await pending.promise; });
  expect(result.current.status).toBeUndefined();
});

it("does not repeat a transient automatic check when ordinary controls become busy and idle", async () => {
  const call = vi.fn(async () => response("unknown"));
  const api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { result, rerender } = renderHook(({ disabled }) => usePlanningModelVerification({ api, selection, disabled }), { initialProps: { disabled: false } });
  await waitFor(() => expect(result.current.status?.phase).toBe("failed"));
  rerender({ disabled: true }); rerender({ disabled: false });
  await new Promise(resolve => setTimeout(resolve,30));
  expect(call).toHaveBeenCalledOnce();
  expect(result.current.status?.phase).toBe("failed");
});

it("retains an in-flight result when controls temporarily become busy", async () => {
  const pending = Promise.withResolvers<ProviderModelCapabilityProbeResultV1>();
  const call = vi.fn(() => pending.promise), api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { result, rerender } = renderHook(({ disabled }) => usePlanningModelVerification({ api, selection, disabled }), { initialProps: { disabled: false } });
  await waitFor(() => expect(result.current.status?.phase).toBe("checking"));
  rerender({ disabled: true });
  await act(async () => { pending.resolve(response("unknown")); await pending.promise; });
  await waitFor(() => expect(result.current.status?.phase).toBe("failed"));
  rerender({ disabled: false });
  expect(call).toHaveBeenCalledOnce();
});

it("rechecks a changed execution binding even if both versions have unknown capability", async () => {
  const call = vi.fn(async () => response("unknown")), api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { result, rerender } = renderHook(({ bindingKey }) => usePlanningModelVerification({ api, selection, bindingKey }), { initialProps: { bindingKey: "a".repeat(64) } });
  await waitFor(() => expect(result.current.status?.phase).toBe("failed"));
  rerender({ bindingKey: "b".repeat(64) });
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
});

it("shares verification across intents that resolve to the same native execution fingerprint", async () => {
  const pending = Promise.withResolvers<ProviderModelCapabilityProbeResultV1>();
  const call = vi.fn(() => pending.promise);
  const api: PlanningVerificationApi = { probeModelCapabilities: call };
  const { rerender } = renderHook(({ mode }: { mode: "fast" | "deep" }) => usePlanningModelVerification({ api, selection, bindingKey: "a".repeat(64), executionConfig: { schema_version: 1, protocol: "chat-completions", response_format: "json", reasoning: { schema_version: 1, mode, effort: "high" }, max_output_tokens: 32768 } }), { initialProps: { mode: "fast" } });
  await waitFor(() => expect(call).toHaveBeenCalledOnce());
  rerender({ mode: "deep" });
  await act(async () => { await Promise.resolve(); });
  expect(call).toHaveBeenCalledOnce();
  await act(async () => { pending.resolve(response("supported")); await pending.promise; });
});
