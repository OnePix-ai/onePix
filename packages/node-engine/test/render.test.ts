import {expect,it} from "vitest";
it("refuses unrelated network origins and ambiguous gateway URLs before routing content",async()=>{
 const {logicalRenderUrl}=await import("../src/render.js");
 expect(logicalRenderUrl("https://onepix-render.invalid/render/manifest.json")).toBe("onepix-render://host/render/manifest.json");
 for(const url of ["https://example.com/render/manifest.json","file:///tmp/source","https://onepix-render.invalid:444/host.js","https://onepix-render.invalid/host.js?x=1","https://user@onepix-render.invalid/host.js"]){expect(()=>logicalRenderUrl(url)).toThrow("render_url_denied");}
});
