import {expect,it,vi} from "vitest";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import * as module from "../../src/utility/composition/production-resource-bindings.js";
const style={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)};
const knowledge={ref:{kind:"knowledge" as const,id:"knowledge",scope:{kind:"global" as const},revision:1,digest:"b".repeat(64)}};
function fixture(){const original=creationFixture();original.resource_bindings=[knowledge];const owner={document:{...original,resource_bindings:[knowledge,{ref:style}]},checkpoint:{context:{prepared_style:style}}};return {original,owner};}
it("verifies only the original prepared style addition and retains all prior resource pins",async()=>{
 const {original,owner}=fixture(),verify=vi.fn(async()=>{});
 await module.verifyProductionResourceBindings(owner as never,original,verify,new AbortController().signal);expect(verify).toHaveBeenCalledWith(style,expect.any(AbortSignal));
});
it.each(["missing-choice","wrong-choice","arbitrary-addition","dropped-pin","replaced-pin","shot-style"])("rejects %s without accepting the current bindings",async mode=>{
 const {original,owner}=fixture();let calls=0;
 if(mode==="arbitrary-addition")owner.document.resource_bindings.push({ref:{...knowledge.ref,id:"foreign"}});
 if(mode==="dropped-pin")owner.document.resource_bindings.shift();
 if(mode==="replaced-pin")owner.document.resource_bindings[0]={ref:{...knowledge.ref,digest:"f".repeat(64)}};
 if(mode==="shot-style")(owner.document.resource_bindings[1] as {target_shot_id?:string}).target_shot_id="shot_1";
 await expect(module.verifyProductionResourceBindings(owner as never,original,async()=>{calls++;if(mode.endsWith("choice"))throw Error(mode);},new AbortController().signal)).rejects.toThrow();
 if(!mode.endsWith("choice"))expect(calls).toBe(0);
});
