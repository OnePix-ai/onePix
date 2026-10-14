/* Exact prospective development observation ruling; no product timeout or budget. */
exports.roughCutObservationMs=180000;
exports.selectedTestTimeout=(scenario,maintenance)=>scenario==="interactive"&&["resource-files","research"].includes(maintenance)?870000:570000;
// Keep the one coherent original observation; never rewrite an earlier detail.
exports.roughCutReviewSnapshot=detail=>{
 const work=detail?.creation,review=work?.pending_review,preview=work?.phase_preview,run=detail?.runs?.at(-1);
 return work?.task_session_id===detail?.task_session_id&&work?.phase==="awaiting_review"&&work?.current_stage==="rough_cut"&&
  review?.stage==="rough_cut"&&review.document_revision===work.document_revision&&detail.creation_document?.revision===review.document_revision&&
  preview?.phase_id===review.id&&preview.document_revision===review.document_revision&&preview.preview?.task_id===run?.task_id&&
  run?.selected===true&&run.status==="awaiting_review"&&!detail.runs.some(value=>value.status==="running"||value.status==="queued")?detail:undefined;
};
exports.extendedOriginalAllowed=(name,argv,env)=>{
 const resource=["entry-interactive-resource-recovery-06","entry-interactive-resource-recovery-07","entry-interactive-resource-recovery-08","entry-interactive-resource-recovery-09","entry-interactive-resource-recovery-10","entry-interactive-resource-recovery-11","entry-interactive-resource-recovery-12"].includes(name)&&env.ONEPIX_INTERACTIVE_MAINTENANCE==="resource-files"&&env.ONEPIX_ENTRY_RECOVERY==="1";
 const research=name==="entry-interactive-roughcut-research-01"&&env.ONEPIX_INTERACTIVE_MAINTENANCE==="research"&&env.ONEPIX_ENTRY_RECOVERY===undefined;
 if(env.ONEPIX_PIPELINE_ENTRY!=="interactive"||!(resource||research))return false;
 const expected=["pnpm","--config.verify-deps-before-run=false","exec","playwright","test","tests/e2e/product-entry-quick.electron.spec.ts","--output",`test-results/playwright/product-entry-${resource?name.slice("entry-".length):"interactive-roughcut-research-01"}`];
 return argv.length===expected.length&&argv.every((arg,index)=>arg===expected[index]);
};
