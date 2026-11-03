import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {CreationDocumentV2} from "@onepix/domain";

type ReviewView=NonNullable<TaskSessionDetailViewV1["creation"]>;
export type PreviewReviewState=Pick<TaskSessionDetailViewV1,"creation_document">&{creation?:Pick<ReviewView,"creation_id"|"document_revision"|"phase"|"current_stage"|"pending_review">|undefined};
export function hasReviewedNewPreview(current:PreviewReviewState,previous:CreationDocumentV2):boolean{
 const document=current.creation_document,work=current.creation,review=work?.pending_review;
 if(!document||document.work_kind!=="video"||previous.work_kind!=="video"||document.id!==previous.id||document.revision<=previous.revision||
  work?.creation_id!==document.id||work.document_revision!==document.revision||work.phase!=="awaiting_review"||
  !review||review.document_revision!==document.revision||review.stage!==work.current_stage)return false;
 return review.artifacts.items.some(ref=>document.artifacts.some(artifact=>artifact.kind==="video"&&artifact.id===ref.id&&artifact.revision===ref.revision&&
  !previous.artifacts.some(before=>before.id===artifact.id&&before.revision===artifact.revision)));
}
