import {expect,it,vi} from "vitest";
import {ExecutionPowerGuard} from "../src/main/execution-power-guard.js";
function fixture(){
 const listeners=new Set<(value:unknown)=>void>(),disposed=new Set<()=>void>();
 const power={start:vi.fn(()=>42),stop:vi.fn(()=>true)},failure=vi.fn();
 const guard=new ExecutionPowerGuard({subscribe:listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},onGenerationDisposed:listener=>{disposed.add(listener);return()=>{disposed.delete(listener);};}},power,failure);
 const emit=(active:boolean)=>{for(const listener of listeners)listener({schema_version:1,request_id:"execution_activity",type:"execution.activity",active,timestamp:"2026-10-29T00:00:00Z"});};
 return{guard,power,failure,listeners,disposed,emit};
}
it("holds one app-suspension assertion only while accepted native work is active",()=>{
 const f=fixture();expect(f.power.start).not.toHaveBeenCalled();f.emit(true);f.emit(true);
 expect(f.power.start).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
 f.emit(false);f.emit(false);expect(f.power.stop).toHaveBeenCalledExactlyOnceWith(42);
 f.emit(true);expect(f.power.start).toHaveBeenCalledTimes(2);f.guard.dispose();
});
it("releases on worker loss and disposal and ignores later callbacks",()=>{
 const f=fixture();f.emit(true);for(const listener of f.disposed)listener();expect(f.power.stop).toHaveBeenCalledTimes(1);
 f.emit(true);const stale=[...f.listeners][0]!;f.guard.dispose();f.guard.dispose();stale({schema_version:1,request_id:"execution_activity",type:"execution.activity",active:true,timestamp:"2026-10-29T00:00:00Z"});
 expect(f.power.stop).toHaveBeenCalledTimes(2);expect(f.power.start).toHaveBeenCalledTimes(2);expect(f.listeners.size).toBe(0);expect(f.disposed.size).toBe(0);
});
it("cleans up an earlier subscription if source registration fails",()=>{
 const cleanup=vi.fn();expect(()=>new ExecutionPowerGuard({subscribe:()=>cleanup,onGenerationDisposed:()=>{throw Error("registration failed");}},{start:()=>1,stop:()=>true})).toThrow("registration failed");
 expect(cleanup).toHaveBeenCalledOnce();
});
it("ignores malformed activity and never turns a power API failure into a task failure",()=>{
 const f=fixture();for(const listener of f.listeners)listener({type:"execution.activity",active:true});expect(f.power.start).not.toHaveBeenCalled();
 f.power.start.mockImplementationOnce(()=>{throw Error("unavailable");});f.failure.mockImplementationOnce(()=>{throw Error("logger failed");});expect(()=>f.emit(true)).not.toThrow();expect(f.failure).toHaveBeenCalledTimes(1);
 f.emit(true);expect(f.power.start).toHaveBeenCalledTimes(2);f.guard.dispose();
});
