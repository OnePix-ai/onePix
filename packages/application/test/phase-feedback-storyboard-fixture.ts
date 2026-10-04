import {pipelineRunCompositionFixture} from "./pipeline-run-composition-fixture.js";
export function feedbackStoryboardProofFixture(){
 const owner=pipelineRunCompositionFixture(),digest="a".repeat(64);
 return {schema_version:1,parent_operation_id:"pipeline_op",admission_digest:digest,
 original:{phase_id:"phase_original",phase_proof_digest:digest,owner_id:"storyboard_original",owner_digest:digest,request_digest:owner.request_digest,policy_digest:digest,target_seal_digest:digest,
 checkpoint:{...owner.checkpoint,completed_stage:"prepare_production",next_stage:"produce_assets"},checkpoint_digest:digest},
 binding:{action_event_id:"action_original",operation_id:"pipeline_op",phase_id:"phase_original",phase_proof_digest:digest,work:{id:"work_original",revision:1,digest},review_id:"review_original",feedback:{event_id:"user_feedback",sequence:5,digest},model_digest:digest,request_digest:digest,resources_digest:digest,intent_digest:digest},
 continuation_id:"continuation_original",original_decision_event_id:"decision_original",request_event_id:"feedback_request",
 decision:{event_id:"feedback_decision",digest},application:{event_id:"feedback_application",operation_id:"local_application"},proposed:{id:"work_original",revision:2,digest}};
}
