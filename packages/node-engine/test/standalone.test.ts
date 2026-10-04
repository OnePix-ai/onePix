import {expect,it} from "vitest";
it("requires explicit host installation and never supplies a replacement user root",async()=>{
 const {standaloneInstallationSchema}=await import("../src/standalone.js");
 expect(standaloneInstallationSchema.safeParse({schema_version:1}).success).toBe(false);
 expect(standaloneInstallationSchema.safeParse({schema_version:1,onePixRoot:"relative/.onepix"}).success).toBe(false);
});
