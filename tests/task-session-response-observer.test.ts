import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
const { create } = createRequire(import.meta.url)("./e2e/fixtures/task-session-response-observer.cjs") as {
 create(options: {write(value: Record<string, unknown>):void;deadlineMs:number}): {attach(child: EventEmitter & {postMessage(...args: unknown[]): unknown}, role:string):void;drain():Promise<void>};
};
it("registers actual response before original forwarding and joins concurrent background commands", async()=>{
 const rows:Record<string,unknown>[]=[]; const calls:unknown[][]=[];
 const child=Object.assign(new EventEmitter(),{postMessage(...args:unknown[]):number{calls.push(args);const command=args[0] as {request_id:string;type:string};if(command.request_id==="sync")child.emit("message",{request_id:"sync",type:"task-session.detail"});return 42;}});
 const observer=create({write:row=>rows.push(row),deadlineMs:500});observer.attach(child,"utility_1");
 const first={request_id:"sync",type:"task-session.get",request:{secret:"not recorded"}};const transfer:unknown[]=[];
 expect(child.postMessage(first,transfer)).toBe(42);expect(calls[0]).toEqual([first,transfer]);
 child.postMessage({request_id:"background",type:"task-session.list"});let done=false;
 const drain=observer.drain().then(()=>{done=true;});await Promise.resolve();expect(done).toBe(false);
 child.emit("message",{request_id:"unrelated",type:"task-session.listed"});await Promise.resolve();expect(done).toBe(false);
 child.emit("message",{request_id:"background",type:"task-session.listed"});await drain;
 expect(rows.at(-1)).toMatchObject({event:"utility_responses_consumed",count:2});expect(JSON.stringify(rows)).not.toContain("not recorded");
});
it.each(["mismatch","failed","exit","timeout","throw"])("retains %s as failed observation without changing original result",async(kind)=>{
 const literal=new Error("original throw");const child=Object.assign(new EventEmitter(),{postMessage(..._args:unknown[]){if(kind==="throw")throw literal;return 7;}});
 const rows:Record<string,unknown>[]=[];const observer=create({write:row=>rows.push(row),deadlineMs:15});observer.attach(child,"utility_1");
 const send=()=>child.postMessage({request_id:"owned",type:"task-session.get"});
 if(kind==="throw")expect(send).toThrow(literal);else expect(send()).toBe(7);
 if(kind==="mismatch")child.emit("message",{request_id:"owned",type:"task-session.listed"});
 if(kind==="failed")child.emit("message",{request_id:"owned",type:"task-session.failed"});
 if(kind==="exit")child.emit("exit",0);
 await expect(observer.drain()).rejects.toThrow();expect(rows.some(row=>row.event==="utility_response_failed")).toBe(true);
});
