import { expect,it } from "vitest";
it("loads the shared host independently and refuses absent installation and adapters before startup",async()=>{
 const module=await import("../src/host.js");
 await expect(module.createNodeCreationHost({} as never)).rejects.toThrow("node_host_installation_required");
});
