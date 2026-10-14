import { expect, it } from "vitest";
import { z } from "zod";
import { AgentCommandRegistry } from "../src/command-registry.js";
it("classifies research independently of media cost and requires original keyed receipt lookup",()=>{
 const command={approval:"conditional" as const,id:"browser.open",version:"1.0.0" as const,description:"Read authorized research",sideEffect:"research" as const,idempotency:"keyed" as const,inputSchema:z.object({url:z.string()}).strict(),outputSchema:z.object({text:z.string()}).strict(),async execute(){return {text:"Evidence"};},async lookup(){return undefined;},async reconcile(){return {status:"unknown" as const,output:{reason:"original_page_unavailable"}};}};
 const registry=new AgentCommandRegistry([command]);
 expect(registry.snapshot()).toMatchObject([{id:"browser.open",side_effect:"research",idempotency:"keyed",has_read_only_lookup:true}]);
 expect(registry.creationDescriptors([{id:"browser.open",version:"1.0.0"}])[0]?.side_effect).toBe("research");
 const {lookup:_lookup,...noLookup}=command;expect(()=>new AgentCommandRegistry([noLookup])).toThrow();
 const {reconcile:_reconcile,...noRecovery}=command;expect(()=>new AgentCommandRegistry([noRecovery])).toThrow();
 expect(()=>new AgentCommandRegistry([{...command,idempotency:"safe"}])).toThrow();
});
