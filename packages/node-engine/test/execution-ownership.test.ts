import {tmpdir} from "node:os";
import {mkdtemp,mkdir,realpath,rm} from "node:fs/promises";
import {resolve,join} from "node:path";
import {afterEach,expect,it} from "vitest";
const homes:string[]=[];
afterEach(async()=>{for(const home of homes.splice(0))await rm(home,{recursive:true,force:true});});
async function temporary(prefix:string){const home=await realpath(await mkdtemp(join(tmpdir(),prefix)));homes.push(home);return home;}
it("rejects an original captured recovery admission after release and same-key reacquisition",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-captured-");await mkdir(join(home,".onepix/data"),{recursive:true});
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
 const home=await temporary("onepix-execution-");await mkdir(join(home,".onepix"));await mkdir(join(home,".onepix","data"));
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)};
 const first=new NativeExecutionOwnership(options),second=new NativeExecutionOwnership(options),signal=new AbortController().signal;
 let entered!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>entered=resolve),hold=new Promise<void>(resolve=>release=resolve);
 const running=first.withTask(`task_${"a".repeat(26)}`,signal,async()=>{entered();await hold;});await started;
 try{await expect(second.withTask(`task_${"a".repeat(26)}`,signal,async()=>{throw Error("must not run");})).rejects.toMatchObject({code:"EXECUTION_BUSY"});
 expect(await second.withTask(`task_${"b".repeat(26)}`,signal,async()=>"independent")).toBe("independent");}finally{release();await running;}
 expect(await second.withTask(`task_${"a".repeat(26)}`,signal,async()=>"released")).toBe("released");
});
it("retains the originating session until its accepted child task actually settles",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-");await mkdir(join(home,".onepix"));await mkdir(join(home,".onepix/data"));
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),signal=new AbortController().signal;
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();let child:Promise<void>|undefined,settled=false;
 const parent=owner.withSession(`task_session_${"a".repeat(26)}`,signal,async()=>{child=owner.withTask(`task_${"a".repeat(26)}`,signal,async()=>{entered.resolve();await finish.promise;});await entered.promise;}).then(()=>{settled=true;});
 await entered.promise;await new Promise(resolve=>setTimeout(resolve,25));
 try{expect(settled).toBe(false);await expect(other.withSession(`task_session_${"a".repeat(26)}`,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});}finally{finish.resolve();await child;await parent;}
});
it("retains a task lease until accepted same-task reentrant work settles",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-reentrant-");await mkdir(join(home,".onepix"));await mkdir(join(home,".onepix/data"));
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),signal=new AbortController().signal,task=`task_${"c".repeat(26)}`;
 const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();let child:Promise<void>|undefined,settled=false;
 const parent=owner.withTask(task,signal,async()=>{child=owner.withTask(task,signal,async()=>{entered.resolve();await finish.promise;});await entered.promise;}).then(()=>{settled=true;});
 await entered.promise;await new Promise(resolve=>setTimeout(resolve,25));
 try{expect(settled).toBe(false);await expect(other.withTask(task,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});}finally{finish.resolve();await child;await parent;}
});

it("returns accepted progress promptly while joining the registered original native lifetime",async()=>{
 const {NativeExecutionOwnership}=await import("../src/execution-ownership.js");
 const home=await temporary("onepix-execution-accepted-");await mkdir(join(home,".onepix"));await mkdir(join(home,".onepix/data"));
 const options={onePixRoot:join(home,".onepix"),executionMode:"development" as const,nativeFsGuardResourcesRoot:resolve(".cache/native-fs-guard",`${process.platform}-${process.arch}`)},owner=new NativeExecutionOwnership(options),other=new NativeExecutionOwnership(options),signal=new AbortController().signal,task=`task_${"d".repeat(26)}`;
 const finish=Promise.withResolvers<void>();let settled=false;
 const result=await owner.untilAccepted<string>(accept=>owner.withTask(task,signal,async()=>{accept("accepted");await finish.promise;}));
 const joining=owner.settle().then(()=>{settled=true;});
 try{expect(result).toBe("accepted");expect(settled).toBe(false);await expect(other.withTask(task,signal,async()=>{})).rejects.toMatchObject({code:"EXECUTION_BUSY"});}finally{finish.resolve();await joining;}
 expect(settled).toBe(true);
});
