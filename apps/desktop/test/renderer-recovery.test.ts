import {afterEach,describe,expect,it,vi} from "vitest";
import {createRendererRecoveryController} from "../src/main/renderer-recovery.js";

function deferred<T>() {
 let resolve!:(value:T)=>void, reject!:(error:Error)=>void;
 const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function harness(){
 let available=true;
 const choice=deferred<"reload"|"close">();
 const reload=vi.fn<(signal:AbortSignal)=>Promise<void>>(async()=>undefined),chooseRecovery=vi.fn(()=>choice.promise),close=vi.fn(()=>{available=false;}),onFailure=vi.fn();
 const controller=createRendererRecoveryController({isAvailable:()=>available,reload,chooseRecovery,close,onFailure});
 return {controller,reload,chooseRecovery,choice,close,onFailure};
}
afterEach(()=>vi.useRealTimers());
describe("main renderer recovery",()=>{
 it("reloads the trusted page once after a renderer exit, then requires an explicit retry",async()=>{
  const h=harness();h.controller.rendererGone("crashed");await flush();
  expect(h.reload).toHaveBeenCalledOnce();expect(h.chooseRecovery).not.toHaveBeenCalled();
  h.controller.rendererGone("oom");await flush();expect(h.reload).toHaveBeenCalledOnce();expect(h.chooseRecovery).toHaveBeenCalledOnce();
  h.choice.resolve("reload");await flush();expect(h.reload).toHaveBeenCalledTimes(2);expect(h.close).not.toHaveBeenCalled();h.controller.dispose();
 });
 it("offers recovery when a reload rejects and coalesces repeated crash signals",async()=>{
  const h=harness();h.reload.mockRejectedValueOnce(Error("load failed"));
  h.controller.rendererGone("crashed");await flush();h.controller.rendererGone("crashed");await flush();
  expect(h.chooseRecovery).toHaveBeenCalledOnce();expect(h.onFailure).toHaveBeenCalledOnce();
  h.choice.resolve("close");await flush();expect(h.close).toHaveBeenCalledOnce();expect(h.reload).toHaveBeenCalledOnce();
 });
 it("ends a hanging reload at the deadline without entering an automatic reload loop",async()=>{
  vi.useFakeTimers();const h=harness(),load=deferred<void>();h.reload.mockImplementation(()=>load.promise);
  h.controller.rendererGone("killed");await flush();await vi.advanceTimersByTimeAsync(10_000);
  expect(h.onFailure).toHaveBeenCalledOnce();expect(h.chooseRecovery).toHaveBeenCalledOnce();expect(h.reload).toHaveBeenCalledOnce();
  load.resolve();await flush();expect(h.chooseRecovery).toHaveBeenCalledOnce();h.controller.dispose();expect(vi.getTimerCount()).toBe(0);
 });
 it("does not lose a second crash during reload or leave that reload hanging",async()=>{
  const h=harness(),load=deferred<void>();h.reload.mockImplementation(()=>load.promise);
  h.controller.rendererGone("crashed");await flush();h.controller.rendererGone("oom");await flush();
  expect(h.chooseRecovery).toHaveBeenCalledOnce();expect(h.reload).toHaveBeenCalledOnce();h.controller.dispose();load.resolve();
 });
 it("ignores normal exit and disposal, including an outstanding native dialog",async()=>{
  const h=harness();h.controller.rendererGone("clean-exit");await flush();expect(h.reload).not.toHaveBeenCalled();
  h.controller.rendererGone("crashed");await flush();h.controller.rendererGone("crashed");await flush();h.controller.dispose();h.choice.resolve("reload");await flush();
  h.controller.rendererGone("crashed");await flush();expect(h.reload).toHaveBeenCalledOnce();expect(h.close).not.toHaveBeenCalled();
 });
});

it("cancels the underlying trusted reload when its deadline expires",async()=>{
 vi.useFakeTimers();let signal:AbortSignal|undefined;
 const load=deferred<void>();
 const controller=createRendererRecoveryController({isAvailable:()=>true,reload:async active=>{signal=active;await load.promise;},chooseRecovery:()=>new Promise(()=>undefined),close:()=>undefined,onFailure:()=>undefined});
 controller.rendererGone("crashed");await flush();await vi.advanceTimersByTimeAsync(10_000);
 expect(signal?.aborted).toBe(true);controller.dispose();load.resolve();
});
