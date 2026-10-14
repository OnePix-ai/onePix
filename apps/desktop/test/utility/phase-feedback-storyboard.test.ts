import {expect,it} from "vitest";
import {DesktopFeedbackStoryboardService} from "../../src/utility/composition/phase-feedback-storyboard.js";
import {feedbackStoryboardProofFixture} from "../../../../packages/application/test/phase-feedback-storyboard-fixture.js";
it("reads an unknown original publication without admitting or rendering another child",async()=>{
 let effects=0,reads=0;
 const service=new DesktopFeedbackStoryboardService({feedbackAuthority:{verify:async(_p:unknown,mode:string)=>{expect(mode).toBe("read");reads++;return {}; }},owners:{get:async()=>undefined,admit:async()=>{effects++;}},composition:{compose:async()=>{effects++;}}} as never);
 expect(await service.lookup(feedbackStoryboardProofFixture() as never,new AbortController().signal)).toBeUndefined();expect(reads).toBe(1);expect(effects).toBe(0);
});
it("checks fresh authority before any source copy or storyboard admission",async()=>{
 let effects=0;
 const service=new DesktopFeedbackStoryboardService({feedbackAuthority:{verify:async()=>{throw Error("phase_feedback_fresh_application_required");}},owners:{get:async()=>{effects++;}},composition:{compose:async()=>{effects++;}}} as never);
 await expect(service.render(feedbackStoryboardProofFixture() as never,new AbortController().signal)).rejects.toThrow("fresh_application_required");expect(effects).toBe(0);
});
