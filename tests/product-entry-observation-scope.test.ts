import {createRequire} from "node:module";
import {expect,it} from "vitest";
const scope=createRequire(import.meta.url)("./e2e/fixtures/product-entry-observation-scope.cjs") as {extendedOriginalAllowed:(name:string,argv:string[],env:Record<string,string|undefined>)=>boolean;selectedTestTimeout:(scenario:string,maintenance:string)=>number;roughCutObservationMs:number};
const argv=(suffix:string)=>["pnpm","--config.verify-deps-before-run=false","exec","playwright","test","tests/e2e/product-entry-quick.electron.spec.ts","--output",`test-results/playwright/product-entry-${suffix}`];
it("routes only the exact approved interactive originals to extended observation",()=>{
 const resource={ONEPIX_PIPELINE_ENTRY:"interactive",ONEPIX_INTERACTIVE_MAINTENANCE:"resource-files",ONEPIX_ENTRY_RECOVERY:"1"};
 const research={ONEPIX_PIPELINE_ENTRY:"interactive",ONEPIX_INTERACTIVE_MAINTENANCE:"research"};
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-06",argv("interactive-resource-recovery-06"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-07",argv("interactive-resource-recovery-07"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-08",argv("interactive-resource-recovery-08"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-09",argv("interactive-resource-recovery-09"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-10",argv("interactive-resource-recovery-10"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-11",argv("interactive-resource-recovery-11"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-resource-recovery-12",argv("interactive-resource-recovery-12"),resource)).toBe(true);
 expect(scope.extendedOriginalAllowed("entry-interactive-roughcut-research-01",argv("interactive-roughcut-research-01"),research)).toBe(true);
 for(const [name,args,env] of [
  ["entry-interactive-resource-recovery-07",argv("interactive-resource-recovery-06"),resource],

  ["entry-interactive-resource-recovery-13",argv("interactive-resource-recovery-13"),resource],
  ["entry-interactive-resource-recovery-12",argv("interactive-resource-recovery-11"),resource],
  ["entry-interactive-resource-recovery-12",argv("interactive-resource-recovery-12"),{...resource,ONEPIX_PIPELINE_ENTRY:"direct"}],
  ["entry-interactive-resource-recovery-12",argv("interactive-resource-recovery-12"),{...resource,ONEPIX_INTERACTIVE_MAINTENANCE:"research"}],
  ["entry-interactive-resource-recovery-12",argv("interactive-resource-recovery-12"),{...resource,ONEPIX_ENTRY_RECOVERY:undefined}],
  ["entry-interactive-resource-recovery-12",[...argv("interactive-resource-recovery-12"),"--workers=1"],resource],
  ["entry-interactive-resource-recovery-12",[...argv("interactive-resource-recovery-12").slice(0,5),"tests/e2e/other.spec.ts",...argv("interactive-resource-recovery-12").slice(6)],resource],
  ["entry-interactive-resource-recovery-11",argv("interactive-resource-recovery-10"),resource],
  ["entry-interactive-resource-recovery-11",argv("interactive-resource-recovery-11"),{...resource,ONEPIX_PIPELINE_ENTRY:"direct"}],
  ["entry-interactive-resource-recovery-11",argv("interactive-resource-recovery-11"),{...resource,ONEPIX_INTERACTIVE_MAINTENANCE:"research"}],
  ["entry-interactive-resource-recovery-11",argv("interactive-resource-recovery-11"),{...resource,ONEPIX_ENTRY_RECOVERY:undefined}],
  ["entry-interactive-resource-recovery-10",argv("interactive-resource-recovery-09"),resource],
  ["entry-interactive-resource-recovery-10",argv("interactive-resource-recovery-10"),{...resource,ONEPIX_PIPELINE_ENTRY:"direct"}],
  ["entry-interactive-resource-recovery-10",argv("interactive-resource-recovery-10"),{...resource,ONEPIX_INTERACTIVE_MAINTENANCE:"research"}],
  ["entry-interactive-resource-recovery-10",argv("interactive-resource-recovery-10"),{...resource,ONEPIX_ENTRY_RECOVERY:undefined}],
  ["entry-interactive-resource-recovery-09",argv("interactive-resource-recovery-08"),resource],
  ["entry-interactive-resource-recovery-09",argv("interactive-resource-recovery-09"),{...resource,ONEPIX_PIPELINE_ENTRY:"direct"}],
  ["entry-interactive-resource-recovery-09",argv("interactive-resource-recovery-09"),{...resource,ONEPIX_INTERACTIVE_MAINTENANCE:"research"}],
  ["entry-interactive-resource-recovery-09",argv("interactive-resource-recovery-09"),{...resource,ONEPIX_ENTRY_RECOVERY:undefined}],
  ["entry-interactive-resource-recovery-08",argv("interactive-resource-recovery-07"),resource],
  ["entry-interactive-resource-recovery-07",argv("interactive-resource-recovery-08"),resource],
  ["entry-interactive-resource-recovery-07",argv("interactive-resource-recovery-07"),{...resource,ONEPIX_ENTRY_RECOVERY:undefined}],
  ["entry-interactive-resource-recovery-05",argv("interactive-resource-recovery-06"),resource],
  ["entry-interactive-resource-recovery-06",argv("interactive-resource-recovery-05"),resource],
  ["entry-interactive-resource-recovery-06",argv("interactive-resource-recovery-06"),{...resource,ONEPIX_PIPELINE_ENTRY:"direct"}],
  ["entry-interactive-resource-recovery-06",argv("interactive-resource-recovery-06"),{...resource,ONEPIX_ENTRY_RECOVERY:undefined}],
  ["entry-interactive-roughcut-research-01",argv("interactive-roughcut-research-01"),{...research,ONEPIX_ENTRY_RECOVERY:"1"}],
  ["entry-interactive-resource-recovery-06",[...argv("interactive-resource-recovery-06"),"--repeat-each=2"],resource],
  ["entry-interactive-resource-recovery-06",[...argv("interactive-resource-recovery-06").slice(0,5),"tests/e2e/other.spec.ts",...argv("interactive-resource-recovery-06").slice(6)],resource],
 ] as [string,string[],Record<string,string|undefined>][])expect(scope.extendedOriginalAllowed(name,args,env)).toBe(false);
});
it("keeps ordinary selected test bounds and fixes only the authorized rough-cut observation",()=>{
 expect(scope.selectedTestTimeout("interactive","resource-files")).toBe(870000);expect(scope.selectedTestTimeout("interactive","research")).toBe(870000);
 for(const scenario of ["quick","plan","direct"])expect(scope.selectedTestTimeout(scenario,"resource-files")).toBe(570000);
 expect(scope.selectedTestTimeout("interactive","other")).toBe(570000);expect(scope.roughCutObservationMs).toBe(180000);
});
