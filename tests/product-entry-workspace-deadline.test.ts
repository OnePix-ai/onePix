import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { reduceCreationJournal, workspaceGrantAllows, type CreationInitializationV1, type CreationJournalEventV1, type CreationJournalHeadV1, type WorkspaceCommandV1 } from "@onepix/agent-contracts";
import { FileCreationAdmissionStore, FileCreationInitializationStore, FileCreationJournalStore, FileCreationModelPinStore, FileCreationSessionStore, FileTaskSessionStore, FileWorkspaceOwnerStore, FsTaskStore, FsTaskWorkspaceStore } from "@onepix/persistence";
import { WorkspaceAuthority, workspaceActionExpiresAt } from "../packages/node-engine/src/internal/main/workspace-authority.js";
import { WorkspaceHost } from "../packages/node-engine/src/internal/main/workspace-host.js";

const original = JSON.parse(readFileSync(new URL("./fixtures/product-entry/interactive06-workspace-authority.json", import.meta.url), "utf8"));
afterEach(() => vi.restoreAllMocks());

function setup(clock = "2026-10-07T05:08:45.873Z", change?: (captured: typeof original, head: CreationJournalHeadV1) => void) {
  const captured = structuredClone(original);
  const events = captured.events as CreationJournalEventV1[];
  let head: CreationJournalHeadV1 | undefined;
  for (const event of events) head = reduceCreationJournal(head, event);
  const action = events.find(event => event.event_id === "6931cf0b-2110-439f-8dba-3cb1fdfc4ee9")!;
  const decision = events.find(event => action.payload.type === "action.intent" && event.event_id === action.payload.decision_event_id)!;
  if (decision.payload.type !== "model.decision" || decision.payload.decision.type !== "command") throw Error("Original command missing");
  expect(events).toHaveLength(80);
  expect(captured.later[0].payload).toMatchObject({ type: "action.observation", status: "unknown", output: { reason: "durable_command_reply_unknown" } });
  expect(head?.continuation?.execution_time?.reservations.at(-1)).toMatchObject({ call_event_id: action.event_id, kind: "tool", reserved_ms: 300000, reserved_at: "2026-10-07T05:08:33.349Z" });
  vi.spyOn(FileCreationSessionStore.prototype, "get").mockResolvedValue(captured.state);
  vi.spyOn(FileTaskSessionStore.prototype, "get").mockResolvedValue(captured.metadata);
  vi.spyOn(FileCreationInitializationStore.prototype, "get").mockResolvedValue(captured.initialization);
  vi.spyOn(FileCreationAdmissionStore.prototype, "get").mockResolvedValue(undefined);
  vi.spyOn(FileWorkspaceOwnerStore.prototype, "get").mockResolvedValue(captured.owner);
  vi.spyOn(FsTaskWorkspaceStore.prototype, "load").mockResolvedValue(captured.workspace);
  vi.spyOn(FsTaskWorkspaceStore.prototype, "loadSnapshot").mockResolvedValue(captured.workspace);
  vi.spyOn(FsTaskStore.prototype, "loadMetadata").mockResolvedValue(captured.taskMetadata);
  vi.spyOn(FileCreationModelPinStore.prototype, "get").mockResolvedValue(captured.modelPin);
  vi.spyOn(FileCreationJournalStore.prototype, "readHead").mockImplementation(async () => structuredClone(head));
  vi.spyOn(FileCreationJournalStore.prototype, "visit").mockImplementation(async (_id, visit) => { for (const event of events) visit(structuredClone(event)); });
  change?.(captured, head!);
  const files = { workspaceRoot: vi.fn(async () => captured.root), assertPermissionPathSpelling: vi.fn(async () => undefined) };
  const now = () => Date.parse(clock);
  const authority = new WorkspaceAuthority({ root: "/read-only-control/agent", tasksRoot: "/read-only-control/tasks", files: files as never, now });
  const create = vi.fn(async (binding: unknown) => binding);
  const nativeLookup = vi.fn(async () => { throw Error("controlled_native_boundary"); });
  const host = new WorkspaceHost({ authenticate: (request, phase, signal) => authority.authenticate(request, phase, signal), files: files as never, evidence: { create, get: vi.fn(), getCompletion: vi.fn(), finishCompletion: vi.fn() } as never, native: { lookup: nativeLookup } as never, now });
  const request = { session_id: captured.initialization.task_session_id, action_id: action.event_id, command: decision.payload.decision.input };
  return { captured, head: head!, events, action, request, authority, host, create, nativeLookup, now };
}

it("the actual v2 rough-cut write reaches the native boundary within its original reserved active time", async () => {
  const { host, request, create, nativeLookup } = setup();
  await expect(host.execute(request, new AbortController().signal)).rejects.toThrow("controlled_native_boundary");
  expect(create).toHaveBeenCalledOnce();
  expect(nativeLookup).toHaveBeenCalledOnce();
});

it("binds the grant to the same original reservation clock rather than the earlier review wall clock", async () => {
  const { authority, request, captured, now } = setup();
  const binding = await authority.authenticate(request, "execute", new AbortController().signal);
  expect(binding.grant.root_identity).toBe(captured.owner.root_identity);
  expect(binding.grant.task_id).toBe(captured.owner.task_id);
  expect(now()).toBeGreaterThan(Date.parse("2026-10-07T05:06:01.427Z"));
  expect(now()).toBeLessThan(Date.parse("2026-10-07T05:13:33.349Z"));
  expect(binding.grant.expires_at).toBe("2026-10-07T05:13:33.349Z");
});

it("the same original authority and write reach admission before the stale wall-clock deadline", async () => {
  const { host, request, create, nativeLookup } = setup("2026-10-07T05:05:00.000Z");
  await expect(host.execute(request, new AbortController().signal)).rejects.toThrow("controlled_native_boundary");
  expect(create).toHaveBeenCalledOnce();
  expect(nativeLookup).toHaveBeenCalledOnce();
});

it.each(["execute", "commit"] as const)("the fixed deadline rejects %s at its exact boundary", async phase => {
  const { authority, request, create, nativeLookup } = setup("2026-10-07T05:13:33.349Z");
  await expect(authority.authenticate(request, phase, new AbortController().signal)).rejects.toThrow("workspace_time_expired");
  expect(create).not.toHaveBeenCalled();
  expect(nativeLookup).not.toHaveBeenCalled();
});

it.each([
  "missing", "kind", "timestamp", "amount", "policy", "start-policy", "accounting", "exhausted", "duplicate", "settled", "retained",
])("v2 rejects a %s reservation before file admission", async control => {
  const { authority, request, create, nativeLookup } = setup(undefined, (captured, head) => {
    const time = head.continuation!.execution_time!, reservation = time.reservations.at(-1)!;
    if (control === "missing") { time.reservations.pop(); time.charged_ms -= reservation.reserved_ms; }
    if (control === "kind") reservation.kind = "model";
    if (control === "timestamp") reservation.reserved_at = "2026-10-07T05:08:34.349Z";
    if (control === "amount") reservation.reserved_ms--;
    if (control === "policy") time.policy.max_dispatch_ms--;
    if (control === "start-policy") captured.events.find((event: CreationJournalEventV1) => event.payload.type === "continuation.start").payload.active_time_policy.max_dispatch_ms--;
    if (control === "accounting") time.charged_ms++;
    if (control === "exhausted") { time.policy.max_active_ms ??= 1800000; time.charged_ms = time.policy.max_active_ms + 1; }
    if (control === "duplicate") captured.events.push(structuredClone(captured.events.at(-1)));
    if (control === "settled") { reservation.elapsed_ms = 0; time.charged_ms -= reservation.reserved_ms; }
    if (control === "retained") reservation.retained = true;
  });
  await expect(authority.authenticate(request, "execute", new AbortController().signal)).rejects.toThrow(/workspace_time_/);
  expect(create).not.toHaveBeenCalled();
  expect(nativeLookup).not.toHaveBeenCalled();
});

it("original UNKNOWN remains lookup-only with its fixed reservation and charged time", async () => {
  const { authority, request, captured, head, create, nativeLookup } = setup("2026-10-07T05:20:00.000Z", (captured, head) => {
    captured.events.push(...captured.later);
    Object.assign(head, captured.savedHead);
  });
  const before = structuredClone(head);
  const binding = await authority.authenticate(request, "lookup", new AbortController().signal);
  expect(binding.grant.expires_at).toBe("2026-10-07T05:13:33.349Z");
  expect(head).toEqual(before);
  expect(head.continuation!.execution_time!.reservations.at(-1)).toMatchObject({ retained: true, reserved_ms: 300000 });
  expect(captured.savedHead.continuation.execution_time.charged_ms).toBe(329166);
  await expect(authority.authenticate(request, "execute", new AbortController().signal)).rejects.toThrow("workspace_time_reservation_unavailable");
  expect(create).not.toHaveBeenCalled();
  expect(nativeLookup).not.toHaveBeenCalled();
});

it("a settled original can be looked up after expiry without a new reservation", async () => {
  const { authority, request, head, events, create, nativeLookup } = setup("2026-10-07T05:20:00.000Z", (captured, head) => {
    const reserve = captured.events.at(-1) as CreationJournalEventV1;
    if (reserve.payload.type !== "execution.time.reserve") throw Error("Original reservation missing");
    const settled: CreationJournalEventV1 = {
      ...reserve,
      event_id: "control_tool_time_settled",
      sequence: captured.events.length,
      timestamp: "2026-10-07T05:08:33.472Z",
      payload: {
        type: "execution.time.settle",
        continuation_id: reserve.payload.continuation_id,
        conversation_id: reserve.payload.conversation_id,
        call_event_id: reserve.payload.call_event_id,
        elapsed_ms: 123,
      },
    };
    captured.events.push(settled);
    Object.assign(head, reduceCreationJournal(head, settled));
  });
  const before = structuredClone({ head, events });
  expect((await authority.authenticate(request, "lookup", new AbortController().signal)).grant.expires_at).toBe("2026-10-07T05:13:33.349Z");
  expect({ head, events }).toEqual(before);
  expect(events.filter(event => event.payload.type === "execution.time.reserve" && event.payload.call_event_id === request.action_id)).toHaveLength(1);
  expect(head.continuation!.execution_time!.reservations.at(-1)).toMatchObject({ elapsed_ms: 123, reserved_ms: 300000 });
  for (const phase of ["execute", "commit"] as const) {
    await expect(authority.authenticate(request, phase, new AbortController().signal)).rejects.toThrow("workspace_time_reservation_unavailable");
  }
  expect(create).not.toHaveBeenCalled();
  expect(nativeLookup).not.toHaveBeenCalled();
});

it("lookup rejects a settled head that is not backed by its original journal", async () => {
  const { authority, request, create, nativeLookup } = setup("2026-10-07T05:20:00.000Z", (_captured, head) => {
    const time = head.continuation!.execution_time!, reservation = time.reservations.at(-1)!;
    reservation.elapsed_ms = 123;
    time.charged_ms -= reservation.reserved_ms - 123;
  });
  await expect(authority.authenticate(request, "lookup", new AbortController().signal)).rejects.toThrow("workspace_time_binding_mismatch");
  expect(create).not.toHaveBeenCalled();
  expect(nativeLookup).not.toHaveBeenCalled();
});

it.each(["work", "message", "revocation"])("preserves the existing %s refusal", async control => {
  const { authority, request, create, nativeLookup } = setup(undefined, captured => {
    if (control === "work") captured.state.document.brief.title = "A different current work";
    if (control === "message") captured.events.push({ ...captured.events.at(-1), sequence: 80, event_id: "newer_control", payload: { type: "user.message", text: "Stop" } });
    if (control === "revocation") captured.owner.revoked = true;
  });
  await expect(authority.authenticate(request, "execute", new AbortController().signal)).rejects.toThrow(control === "revocation" ? "workspace_not_authorized" : "conversation_action_stale");
  expect(create).not.toHaveBeenCalled();
  expect(nativeLookup).not.toHaveBeenCalled();
});

it.each(["v1", "absent"])("the %s original policy keeps its old fixed expiry and expired Host refusal", async control => {
  const { captured, events, action, head, request, authority, now } = setup();
  const start = events.find(event => event.payload.type === "continuation.start")!;
  // This pure legacy branch control changes no saved identity or original evidence.
  const { active_time: _active, max_model_calls: _models, ...legacy } = captured.initialization.local_tool_policy;
  const input = { ...captured.initialization, local_tool_policy: control === "v1" ? { ...legacy, schema_version: 1, max_tool_calls: 64 } : undefined } as CreationInitializationV1;
  const expires = workspaceActionExpiresAt(input, start, action as never, events, head, "execute", now());
  expect(expires).toBe("2026-10-07T05:06:01.427Z");
  const grant = { ...(await authority.authenticate(request, "execute", new AbortController().signal)).grant, expires_at: expires };
  expect(workspaceGrantAllows(grant, request.command as WorkspaceCommandV1, now())).toBe(false);
  expect(workspaceGrantAllows(grant, request.command as WorkspaceCommandV1, Date.parse("2026-10-07T05:05:00.000Z"))).toBe(true);
});
