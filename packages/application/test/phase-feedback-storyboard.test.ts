import {expect,it} from "vitest";
import {pipelineCompositionPhaseSchema} from "../src/creation/pipeline-run-composition.js";
import {phaseFeedbackStoryboardProofSchema} from "../src/creation/phase-feedback-storyboard.js";
import {feedbackStoryboardProofFixture} from "./phase-feedback-storyboard-fixture.js";


it("binds a pre-confirmation storyboard to its original phase and one actual feedback application",()=>{
 const value=feedbackStoryboardProofFixture();expect(phaseFeedbackStoryboardProofSchema.safeParse(value).success).toBe(true);
 for(const altered of [
 {...value,parent_operation_id:"foreign"},
 {...value,original:{...value.original,phase_id:"foreign"}},
 {...value,proposed:{...value.proposed,revision:3}},
 {...value,proposed:{...value.proposed,id:"other_work"}},
 {...value,original:{...value.original,checkpoint:{...value.original.checkpoint,next_stage:"post_production"}}},
 {...value,production_plan:{}},
 ])expect(phaseFeedbackStoryboardProofSchema.safeParse(altered).success).toBe(false);
});

it("retains exact feedback proof on storyboard only",()=>{
 const proof=feedbackStoryboardProofFixture();
 const phase={kind:"storyboard",phase_id:proof.original.phase_id,source_map:[{shot_id:"shot_1",source:{id:"image",revision:0},treatment:"selected-source"}],feedback_derivation:proof};
 expect(pipelineCompositionPhaseSchema.safeParse(phase).success).toBe(true);
 expect(pipelineCompositionPhaseSchema.safeParse({...phase,kind:"final"}).success).toBe(false);
});
