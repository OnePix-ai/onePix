import { EventEmitter } from "node:events";
import {afterEach,describe,expect,it,vi} from "vitest";
import {createRecoverableMainWindowAdapter,type RecoverableWindow} from "../src/main/recoverable-main-window.js";
import {trustedAppUrl} from "../src/main/security-policy.js";
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
class NativeWindow implements RecoverableWindow {
 readonly events=new EventEmitter();
 emit(event:string,...args:unknown[]){return this.events.emit(event,...args);}
 listenerCount(event:string){return this.events.listenerCount(event);}
 destroyed=false;
 loadURL=vi.fn<(url:string)=>Promise<void>>(async()=>undefined);
 destroy=vi.fn(()=>{this.destroyed=true;this.emit("closed");});
 isDestroyed=()=>this.destroyed;
 webContents={onWillNavigate:vi.fn((_handler:(url:string)=>boolean)=>vi.fn()),setWindowOpenHandler:vi.fn()};
 onRendererGone(listener:(reason:string,code:number)=>void){this.events.on("gone",listener);return()=>{this.events.removeListener("gone",listener);};}
 on(event:"closed",listener:()=>void){this.events.on(event,listener);return()=>{this.events.removeListener(event,listener);};}
}
function harness(){
 const windows:NativeWindow[]=[],choice:{resolve?:(value:"reload"|"close")=>void}={};
 const createWindow=vi.fn((_previous?:NativeWindow)=>{const value=new NativeWindow();windows.push(value);return value;});
 const chooseRecovery=vi.fn(()=>new Promise<"reload"|"close">(resolve=>{choice.resolve=resolve;}));
 const adapter=createRecoverableMainWindowAdapter({createWindow,isShuttingDown:()=>false,chooseRecovery,onRendererGone:vi.fn(),onFailure:vi.fn()});
 return{windows,choice,createWindow,chooseRecovery,adapter};
}
afterEach(()=>vi.useRealTimers());
describe("recoverable main window adapter",()=>{
 it("replaces crashed WebContents, reapplies guards, and retains stable cleanup ownership",async()=>{
  const h=harness(),closed=vi.fn(),navigate=vi.fn(()=>false),open=()=>({action:"deny" as const});
  h.adapter.on("closed",closed);const cleanup=h.adapter.webContents.onWillNavigate(navigate);h.adapter.webContents.setWindowOpenHandler(open);
  h.windows[0]!.emit("gone","crashed",139);await flush();
  expect(h.windows).toHaveLength(2);expect(h.createWindow).toHaveBeenLastCalledWith(h.windows[0]);
  expect(h.windows[1]!.loadURL).toHaveBeenCalledWith(trustedAppUrl);
  expect(h.windows[1]!.webContents.onWillNavigate).toHaveBeenCalledWith(navigate);expect(h.windows[1]!.webContents.setWindowOpenHandler).toHaveBeenCalledWith(open);
  expect(h.windows[0]!.destroy).toHaveBeenCalledOnce();expect(h.windows[0]!.listenerCount("gone")).toBe(0);expect(closed).not.toHaveBeenCalled();expect(h.adapter.isDestroyed()).toBe(false);
  cleanup();h.adapter.destroy();expect(h.windows[1]!.destroy).toHaveBeenCalledOnce();expect(closed).toHaveBeenCalledOnce();
 });
 it("keeps one automatic recovery budget across replacement windows",async()=>{
  const h=harness();h.windows[0]!.emit("gone","crashed",139);await flush();h.windows[1]!.emit("gone","oom",9);await flush();
  expect(h.windows).toHaveLength(2);expect(h.chooseRecovery).toHaveBeenCalledWith(h.windows[1]);
  h.choice.resolve?.("reload");await flush();expect(h.windows).toHaveLength(3);expect(h.windows[1]!.destroy).toHaveBeenCalledOnce();h.adapter.destroy();
 });
 it("destroys a hanging candidate on timeout and keeps the original for explicit recovery",async()=>{
  vi.useFakeTimers();const h=harness();let release!:()=>void;
  const create=h.createWindow.getMockImplementation()!;h.createWindow.mockImplementationOnce(previous=>{const value=create(previous);value.loadURL.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));return value;});
  h.windows[0]!.emit("gone","crashed",139);await flush();await vi.advanceTimersByTimeAsync(10_000);
  expect(h.windows[1]!.destroy).toHaveBeenCalledOnce();expect(h.windows[1]!.listenerCount("gone")).toBe(0);expect(h.windows[0]!.destroy).not.toHaveBeenCalled();expect(h.chooseRecovery).toHaveBeenCalledWith(h.windows[0]);
  h.choice.resolve?.("close");await flush();expect(h.adapter.isDestroyed()).toBe(true);expect(h.windows[0]!.destroy).toHaveBeenCalledOnce();release();await flush();expect(vi.getTimerCount()).toBe(0);
 });
 it("closes both windows if the user closes a candidate during recovery",async()=>{
  const h=harness();let release!:()=>void;const create=h.createWindow.getMockImplementation()!;
  h.createWindow.mockImplementationOnce(previous=>{const value=create(previous);value.loadURL.mockImplementation(()=>new Promise(resolve=>{release=resolve;}));return value;});
  const closed=vi.fn();h.adapter.on("closed",closed);h.windows[0]!.emit("gone","crashed",139);await flush();h.windows[1]!.destroy();await flush();
  expect(h.windows[0]!.destroy).toHaveBeenCalledOnce();expect(closed).toHaveBeenCalledOnce();expect(h.adapter.isDestroyed()).toBe(true);release();await flush();expect(h.chooseRecovery).not.toHaveBeenCalled();
 });
 it("handles window creation failure without retiring the original",async()=>{
  const h=harness();h.createWindow.mockImplementationOnce(()=>{throw Error("construction failed");});
  h.windows[0]!.emit("gone","crashed",139);await flush();expect(h.chooseRecovery).toHaveBeenCalledWith(h.windows[0]);expect(h.windows[0]!.destroy).not.toHaveBeenCalled();h.adapter.destroy();
 });
});

it("keeps the live replacement while retaining a failed old disposer for retry",async()=>{
 const h=harness();const dispose=vi.fn<()=>void>().mockImplementationOnce(()=>{throw Error("disposer failed");});
 h.windows[0]!.webContents.onWillNavigate.mockReturnValueOnce(dispose);h.adapter.webContents.onWillNavigate(()=>false);
 h.windows[0]!.emit("gone","crashed",139);await flush();
 expect(h.windows[0]!.destroy).toHaveBeenCalledOnce();expect(h.windows[0]!.listenerCount("gone")).toBe(0);expect(h.windows[1]!.destroy).not.toHaveBeenCalled();expect(h.adapter.isDestroyed()).toBe(false);
 h.adapter.destroy();expect(dispose).toHaveBeenCalledTimes(2);expect(h.windows[1]!.destroy).toHaveBeenCalledOnce();
});
it("attempts every close action and retries retained failures on subsequent destroy",()=>{
 const h=harness(),closed=vi.fn();h.adapter.on("closed",closed);
 const dispose=vi.fn<()=>void>().mockImplementationOnce(()=>{throw Error("disposer failed");});h.windows[0]!.webContents.onWillNavigate.mockReturnValueOnce(dispose);h.adapter.webContents.onWillNavigate(()=>false);
 h.windows[0]!.destroy.mockImplementationOnce(()=>{throw Error("destroy failed");});
 expect(()=>h.adapter.destroy()).toThrow("cleanup failed");expect(closed).toHaveBeenCalledOnce();expect(h.windows[0]!.listenerCount("gone")).toBe(0);
 expect(()=>h.adapter.destroy()).not.toThrow();expect(dispose).toHaveBeenCalledTimes(2);expect(h.windows[0]!.destroy).toHaveBeenCalledTimes(2);expect(closed).toHaveBeenCalledOnce();
});
