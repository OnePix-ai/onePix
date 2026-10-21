import {expect,it} from "vitest";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
it("projects original named assets and canonical screenplay, with no model effects during preview verification",async()=>{
 const {NativeProductionWorkView}=await import("../../../../packages/node-engine/src/internal/utility/short-drama/work-view.js"),{f,options,owner}=await dramaStoryboardHostFixture(),admission=f.f.f.f.admission,active=new AbortController().signal;await owner.produce(admission,active);const state=f.f.f.f.state;
 const view=new NativeProductionWorkView({...options,admission:async()=>admission,state:async()=>state});const summary=await view.read(admission.task_session_id,active);expect(summary?.assets).toHaveLength(3);expect(summary?.roles).toHaveLength(2);expect(summary?.dialogue).toHaveLength(2);expect(summary?.boards).toHaveLength(3);expect(summary?.assessment).toBe("not-assessed");const before=f.f.f.submits();expect(await view.verifyPreview(admission.task_session_id,state.document.revision,summary!.assets[0]!.views[0]!.artifact,active)).toBe(true);expect(f.f.f.submits()).toBe(before);
 await expect(view.verifyPreview("task_session_foreign",state.document.revision,summary!.assets[0]!.views[0]!.artifact,active)).rejects.toThrow();
});
