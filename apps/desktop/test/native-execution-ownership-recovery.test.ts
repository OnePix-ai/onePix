import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { NativeExecutionOwnership } from "../../../packages/node-engine/src/execution-ownership.js";
import { NativeFsGuardClient, NativeFsGuardClientError, type ProjectMutationLease } from "../../../packages/node-engine/src/internal/native-fs-guard/client.js";

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
function lease() {
  const controller = new AbortController();
  const value: ProjectMutationLease = { signal: controller.signal, release: vi.fn(async () => undefined), verifyActive: vi.fn(async () => { controller.signal.throwIfAborted(); }) };
  return { controller, value };
}
async function owner() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "onepix-native-resume-"))); roots.push(root);
  const onePixRoot = join(root, ".onepix"); await mkdir(join(onePixRoot, "data"), { recursive: true });
  return new NativeExecutionOwnership({ onePixRoot, nativeFsGuardResourcesRoot: root, executionMode: "development" });
}
const id = `task_session_${"r".repeat(26)}`;

it("preserves native execution loss when disposed lease cleanup rejects its spent authority", async () => {
  const original = lease(), ownership = await owner();
  const loss = new NativeFsGuardClientError("NATIVE_FS_GUARD_EXECUTION_LOST");
  vi.spyOn(NativeFsGuardClient.prototype, "acquireExecutionLease").mockResolvedValue(original.value);
  vi.mocked(original.value.release).mockRejectedValue(new NativeFsGuardClientError("NATIVE_FS_GUARD_AUTHORITY_INVALID"));
  await expect(ownership.withSession(id, new AbortController().signal, async signal => {
    original.controller.abort(loss);
    signal.throwIfAborted();
  })).rejects.toBe(loss);
  expect(original.value.release).toHaveBeenCalledOnce();
});

it("retains a cleanup failure when the native lease has not been lost", async () => {
  const original = lease(), ownership = await owner();
  const failure = new NativeFsGuardClientError("NATIVE_FS_GUARD_AUTHORITY_INVALID");
  vi.spyOn(NativeFsGuardClient.prototype, "acquireExecutionLease").mockResolvedValue(original.value);
  vi.mocked(original.value.release).mockRejectedValue(failure);
  await expect(ownership.withSession(id, new AbortController().signal, async () => "done")).rejects.toBe(failure);
});

it("takes a fresh control lease only after the lost original native process is joined", async () => {
  const first = lease(), second = lease(), nativeClosed = Promise.withResolvers<void>();
  vi.mocked(first.value.release).mockImplementation(() => nativeClosed.promise);
  const acquire = vi.spyOn(NativeFsGuardClient.prototype, "acquireExecutionLease").mockResolvedValueOnce(first.value).mockResolvedValue(second.value);
  const ownership = await owner(), entered = Promise.withResolvers<void>(), finishOld = Promise.withResolvers<void>();
  let oldAdmission!: ReturnType<NativeExecutionOwnership["admission"]>;
  const original = ownership.withSession(id, new AbortController().signal, async () => { oldAdmission = ownership.admission(); entered.resolve(); await finishOld.promise; });
  void original.catch(() => undefined); await entered.promise;
  first.controller.abort(Error("native helper expired during sleep"));
  const control = ownership.withSessionControl(id, new AbortController().signal, async () => { await ownership.admission().verify(); return "restored"; });
  void control.catch(() => undefined);
  try {
    await vi.waitFor(() => expect(first.value.release).toHaveBeenCalled());
    expect(acquire).toHaveBeenCalledTimes(1);
    nativeClosed.resolve();
    await expect(control).resolves.toBe("restored");
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(() => oldAdmission.assertActive?.()).toThrow();
  } finally { nativeClosed.resolve(); finishOld.resolve(); await original.catch(() => undefined); }
});

it("does not let a stale callback promote itself into a new execution owner", async () => {
  const first = lease(), acquire = vi.spyOn(NativeFsGuardClient.prototype, "acquireExecutionLease").mockResolvedValue(first.value);
  const ownership = await owner();
  await expect(ownership.withSession(id, new AbortController().signal, async () => {
    first.controller.abort(Error("lost"));
    await expect(ownership.withSessionControl(id, new AbortController().signal, async () => "forbidden")).rejects.toThrow();
    expect(acquire).toHaveBeenCalledOnce();
  })).rejects.toThrow();
});

it("rejects a different-key task started by a lost session callback", async () => {
  const first=lease(),acquire=vi.spyOn(NativeFsGuardClient.prototype,"acquireExecutionLease").mockResolvedValueOnce(first.value).mockResolvedValue(lease().value);
  const ownership=await owner(),entered=vi.fn();
  await expect(ownership.withSession(id,new AbortController().signal,async()=>{
    first.controller.abort(Error("lost"));
    await expect(ownership.withTask(`task_${"s".repeat(26)}`,new AbortController().signal,async()=>{entered();})).rejects.toThrow();
  })).rejects.toThrow();
  expect(entered).not.toHaveBeenCalled();expect(acquire).toHaveBeenCalledOnce();
});

it("rechecks its original session after acquiring a child lease",async()=>{
  const parent=lease(),child=lease(),ownership=await owner(),entered=vi.fn();
  vi.spyOn(NativeFsGuardClient.prototype,"acquireExecutionLease").mockResolvedValueOnce(parent.value).mockImplementationOnce(async()=>{parent.controller.abort(Error("lost during acquisition"));return child.value;});
  await expect(ownership.withSession(id,new AbortController().signal,async()=>{
    await ownership.withTask(`task_${"s".repeat(26)}`,new AbortController().signal,async()=>{entered();});
  })).rejects.toThrow();
  expect(entered).not.toHaveBeenCalled();expect(child.value.release).toHaveBeenCalledOnce();
});

it("rechecks its originating session after verifying an independent control lease",async()=>{
  const child=lease(),parent=lease(),ownership=await owner(),entered=vi.fn(),started=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
  vi.spyOn(NativeFsGuardClient.prototype,"acquireExecutionLease").mockResolvedValueOnce(child.value).mockResolvedValueOnce(parent.value);
  const task=`task_${"s".repeat(26)}`;
  const running=ownership.withTask(task,new AbortController().signal,async()=>{started.resolve();await finish.promise;});
  await started.promise;
  try{
    vi.mocked(child.value.verifyActive).mockImplementationOnce(async()=>{parent.controller.abort(Error("lost during verification"));});
    await expect(ownership.withSession(id,new AbortController().signal,async()=>{
      await ownership.withTaskControl(task,new AbortController().signal,async()=>{entered();});
    })).rejects.toThrow();
    expect(entered).not.toHaveBeenCalled();
  }finally{finish.resolve();await running;}
});
