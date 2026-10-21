import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {TaskSessionApi} from "../../../../preload/task-session-api.js";
import {newTaskSessionOperationId} from "./task-session-identities.js";
import {useI18n} from "../../localization/LocaleProvider.js";
/** Optional human verdict on the exact selected output; never a pipeline approval barrier. */
export function ProductionAssessmentDetails({api,detail,busy,apply}:{api:TaskSessionApi;detail:TaskSessionDetailViewV1;busy:boolean;apply:(action:()=>Promise<TaskSessionDetailViewV1>)=>void}){
 const {t}=useI18n(),value=detail.creation_assessment;if(!value||!detail.creation||!detail.creation_document)return null;const {assessment,current}=value;
 const record=(verdict:"pass"|"fail")=>apply(()=>api.creationAssessment({schema_version:1,task_session_id:detail.task_session_id,operation_id:newTaskSessionOperationId(),expected_revision:detail.creation!.aggregate_revision,document_revision:detail.creation_document!.revision,report_id:assessment.quality.id,subject_digest:value.subject_digest,verdict}));
 return <div className="creation-production-assessment"><p>{t("creation.assessment.technical")}：{assessment.deterministic.status} · {t("creation.assessment.observation")}：{assessment.perceptual.status}</p><p>{!current?t("creation.assessment.stale"):t(`creation.assessment.human.${assessment.human.status}`)}</p><button disabled={busy||!current||detail.creation.phase!=="completed"} onClick={()=>record("pass")}>{t("creation.assessment.pass")}</button><button disabled={busy||!current||detail.creation.phase!=="completed"} onClick={()=>record("fail")}>{t("creation.assessment.fail")}</button></div>;
}
