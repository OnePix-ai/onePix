import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../src/internal/shared/onepix-user-data-layout.js";
import {tmpdir} from "node:os";
import {mkdtemp,mkdir,realpath,rm} from "node:fs/promises";
import {resolve,join} from "node:path";
import {afterEach,expect,it,vi} from "vitest";
const homes:string[]=[];
afterEach(async()=>{for(const home of homes.splice(0))await rm(home,{recursive:true,force:true});});
async function temporary(prefix:string){const home=await realpath(await mkdtemp(join(tmpdir(),prefix)));homes.push(home);return home;}
it("rejects an original captured recovery admission after release and same-key reacquisition",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-captured-");await mkdir(createOnePixUserDataLayoutFromRoot(join(home, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const owner=new NativeExecutionOwnership({onePixRoot:join(home,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)}),task=`task_${"k".repeat(26)}`;
 let original:ReturnType<InstanceType<typeof NativeExecutionOwnership>["admission"]>;
 await owner.withTask(task,new AbortController().signal,async()=>{original=owner.admission();await original.verify();});
 await owner.withTask(task,new AbortController().signal,async()=>{
  await expect(original!.verify()).rejects.toThrow("execution_owner_expired");expect(()=>original!.signal.throwIfAborted()).not.toThrow();
  await owner.admission().verify();
 });
});
it("holds actual native ownership per task while an unrelated task remains independently available",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-");await mkdir(join(home,".onepix"));await mkdir(createOnePixUserDataLayoutFromRoot(join(home, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)};
 const first=new NativeExecutionOwnership(options),second=new NativeExecutionOwnership(options),signal=new AbortController().signal;
 let entered!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>entered=resolve),hold=new Promise<void>(resolve=>release=resolve);
 const running=first.withTask(`task_${"a".repeat(26)}`,signal,async()=>{entered();await hold;});await started;
 try{await expect(second.withTask(`task_${"a".repeat(26)}`,signal,async()=>{throw Error("must not run");})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
 await expect(second.withTaskControl(`task_${"a".repeat(26)}`,signal,async()=>{throw Error("must not share foreign owner");})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
 expect(await second.withTask(`task_${"b".repeat(26)}`,signal,async()=>"independent")).toBe("independent");}finally{release();await running;}
 expect(await second.withTask(`task_${"a".repeat(26)}`,signal,async()=>"released")).toBe("released");
});
it("retains the originating session until its accepted child task actually settles",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-");await mkdir(join(home,".onepix"));await mkdir(createOnePixUserDataLayoutFromRoot(join(home, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),signal=new AbortController().signal;
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();let child:Promise<void>|undefined,settled=false;
 const parent=owner.withSession(`task_session_${"a".repeat(26)}`,signal,async()=>{child=owner.withTask(`task_${"a".repeat(26)}`,signal,async()=>{entered.resolve();await finish.promise;});await entered.promise;}).then(()=>{settled=true;});
 await entered.promise;await new Promise(resolve=>setTimeout(resolve,25));
 try{expect(settled).toBe(false);await expect(other.withSession(`task_session_${"a".repeat(26)}`,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});}finally{finish.resolve();await child;await parent;}
});
it("retains a task lease until accepted same-task reentrant work settles",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-reentrant-");await mkdir(join(home,".onepix"));await mkdir(createOnePixUserDataLayoutFromRoot(join(home, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),signal=new AbortController().signal,task=`task_${"c".repeat(26)}`;
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();let child:Promise<void>|undefined,settled=false;
 const parent=owner.withTask(task,signal,async()=>{child=owner.withTask(task,signal,async()=>{entered.resolve();await finish.promise;});await entered.promise;}).then(()=>{settled=true;});
 await entered.promise;await new Promise(resolve=>setTimeout(resolve,25));
 try{expect(settled).toBe(false);await expect(other.withTask(task,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});}finally{finish.resolve();await child;await parent;}
});

it("returns accepted progress promptly while joining the registered original native lifetime",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-accepted-");await mkdir(join(home,".onepix"));await mkdir(createOnePixUserDataLayoutFromRoot(join(home, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot, { recursive: true });
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),signal=new AbortController().signal,task=`task_${"d".repeat(26)}`;
 const finish=Promise.withResolvers<void>();let settled=false;
 const result=await owner.untilAccepted<string>(accept=>owner.withTask(task,signal,async()=>{accept("accepted");await finish.promise;}));
 const joining=owner.settle().then(()=>{settled=true;});
 try{expect(result).toBe("accepted");expect(settled).toBe(false);await expect(other.withTask(task,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});}finally{finish.resolve();await joining;}
 expect(settled).toBe(true);
});

it("joins the original local session release without cancelling it or authorizing a foreign owner",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-session-join-");await mkdir(createOnePixUserDataLayoutFromRoot(join(home, ".onepix"), onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)};
 const owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),session=`task_session_${"e".repeat(26)}`;
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>(),signal=new AbortController().signal;
 const running=owner.withSession(session,signal,async active=>{entered.resolve();await finish.promise;active.throwIfAborted();await owner.admission().verify();});
 await entered.promise;
 const controller=new AbortController();const cancelledJoin=owner.joinSession(session,controller.signal);
 controller.abort(Error("new request cancelled"));await expect(cancelledJoin).rejects.toThrow("new request cancelled");
 let joined=false;const joining=owner.joinSession(session,signal).then(()=>{joined=true;});
 try{
  // Joining an unknown local owner is a no-op, never a foreign lock retry.
  await other.joinSession(session,signal);
  await expect(other.withSession(session,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
  expect(joined).toBe(false);
  await owner.withSessionControl(session,signal,async()=>{await expect(owner.joinSession(session,signal)).rejects.toThrow("execution_owner_join_reentrant");});
 }finally{finish.resolve();await running;await joining;}
 expect(joined).toBe(true);
 const nextEntered=Promise.withResolvers<void>(),nextFinish=Promise.withResolvers<void>();
 const nextOwner=other.withSession(session,signal,async()=>{nextEntered.resolve();await nextFinish.promise;});
 await nextEntered.promise;
 try{
  // The completed join is not a permit: a later owner can win the real lock.
  await expect(owner.withSession(session,signal,async()=>{throw Error("must not write");})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
 }finally{nextFinish.resolve();await nextOwner;}
 expect(await owner.withSession(session,signal,async()=>"current owner")).toBe("current owner");
});

it.each(["task","session"] as const)("shares an in-flight local %s control lease between simultaneous readers",async kind=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-control-race-");await mkdir(createOnePixUserDataLayoutFromRoot(join(home,".onepix"),onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const owner=new NativeExecutionOwnership({onePixRoot:join(home,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)}),signal=new AbortController().signal;
 const id=kind==="task"?`task_${"s".repeat(26)}`:`task_session_${"s".repeat(26)}`,control=kind==="task"?owner.withTaskControl.bind(owner):owner.withSessionControl.bind(owner);
 const {NativeFsGuardClient}=await import("../src/internal/native-fs-guard/client.js");
 const acquiring=Promise.withResolvers<void>(),publish=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>(),acquire=NativeFsGuardClient.prototype.acquireExecutionLease;
 let original=true;
 const spy=vi.spyOn(NativeFsGuardClient.prototype,"acquireExecutionLease").mockImplementation(async function(this:InstanceType<typeof NativeFsGuardClient>,...args){const lease=await acquire.apply(this,args);if(original){original=false;acquiring.resolve();await publish.promise;}return lease;});
 const first=control(id,signal,async()=>{await finish.promise;await owner.admission().verify();return "first";});
 await acquiring.promise;
 const second=control(id,signal,async()=>{await owner.admission().verify();return "second";});
 const cancellation=new AbortController(),cancelled=control(id,cancellation.signal,async()=>{throw Error("cancelled control must not run");});
 cancellation.abort(Error("reader cancelled"));
 const cancelledCheck=expect(cancelled).rejects.toThrow("reader cancelled");
 const write=kind==="task"?owner.withTask.bind(owner):owner.withSession.bind(owner);
 const busyWriteCheck=expect(write(id,signal,async()=>{throw Error("concurrent write must not run");})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
 publish.resolve();
 const observed=Promise.allSettled([first,second]);
 try{await cancelledCheck;await busyWriteCheck;await expect(second).resolves.toBe("second");}finally{finish.resolve();await observed;spy.mockRestore();}
 expect(await observed).toEqual([{status:"fulfilled",value:"first"},{status:"fulfilled",value:"second"}]);
 expect(()=>owner.admission()).toThrow("execution_owner_unavailable");
});


it.each(["task", "session"] as const)("keeps a fresh %s control admission independent of the cancelled original caller", async kind => {
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-control-signal-");
 await mkdir(createOnePixUserDataLayoutFromRoot(join(home,".onepix"),onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const owner=new NativeExecutionOwnership({onePixRoot:join(home,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)});
 const id=kind==="task"?`task_${"u".repeat(26)}`:`task_session_${"u".repeat(26)}`;
 const run=kind==="task"?owner.withTask.bind(owner):owner.withSession.bind(owner);
 const control=kind==="task"?owner.withTaskControl.bind(owner):owner.withSessionControl.bind(owner);
 const caller=new AbortController(),controlCaller=new AbortController(),entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
 let original:ReturnType<typeof owner.admission>|undefined;
 const running=run(id,caller.signal,async()=>{original=owner.admission();entered.resolve();await finish.promise;});
 await entered.promise;
 caller.abort(new DOMException("Original request ended","AbortError"));
 try {
  await control(id,controlCaller.signal,async active=>{
   expect(active.aborted).toBe(false);
   expect(original!.signal.aborted).toBe(true);
   await expect(original!.verify()).rejects.toMatchObject({name:"AbortError"});
   expect(owner.currentSignal()?.aborted).toBe(false);
   const fresh=owner.admission();
   expect(fresh.signal.aborted).toBe(false);
   await fresh.verify();
   if(kind==="task")await owner.verifyTask(id);
   if(kind==="session")await owner.withTask(`task_${"v".repeat(26)}`,active,async()=>{await owner.admission().verify();});
   controlCaller.abort(new DOMException("Fresh control ended","AbortError"));
   expect(fresh.signal.aborted).toBe(true);
   await expect(fresh.verify()).rejects.toMatchObject({name:"AbortError"});
  });
 } finally {finish.resolve();await running;}
 await expect(original!.verify()).rejects.toThrow("execution_owner_expired");
});


it("uses the nested same-key cancellation view without reviving or cancelling the outer admission",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-reentrant-signal-");
 await mkdir(createOnePixUserDataLayoutFromRoot(join(home,".onepix"),onePixPathFlavorForPlatform(process.platform)).dataRoot,{recursive:true});
 const owner=new NativeExecutionOwnership({onePixRoot:join(home,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)}),task=`task_${"w".repeat(26)}`;
 await owner.withTask(task,new AbortController().signal,async()=>{
  const outer=owner.admission(),nestedCaller=new AbortController();
  await owner.withTask(task,nestedCaller.signal,async active=>{
   const nested=owner.admission();nestedCaller.abort(new DOMException("Nested caller ended","AbortError"));
   expect(active.aborted).toBe(true);expect(owner.currentSignal()?.aborted).toBe(true);expect(nested.signal.aborted).toBe(true);
   await expect(nested.verify()).rejects.toMatchObject({name:"AbortError"});
   await expect(owner.verifyTask(task)).rejects.toMatchObject({name:"AbortError"});
   expect(outer.signal.aborted).toBe(false);await outer.verify();
  });
  expect(owner.currentSignal()?.aborted).toBe(false);await outer.verify();
 });
});

it("reports accepted background lifetime as active until it settles, including failure",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-activity-"),activity:boolean[]=[];
 const owner=new NativeExecutionOwnership({onePixRoot:join(home,".onepix"),executionMode:"development",nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`),onActivity:active=>activity.push(active)});
 const finish=Promise.withResolvers<void>();
 const accepted=owner.untilAccepted<string>(async accept=>{accept("accepted");await finish.promise;throw Error("background failed");});
 expect(activity.at(-1)).toBe(true);expect(await accepted).toBe("accepted");expect(activity.at(-1)).toBe(true);
 finish.resolve();await expect(owner.settle()).rejects.toThrow("execution_lifetime_unresolved");expect(activity.at(-1)).toBe(false);
});
