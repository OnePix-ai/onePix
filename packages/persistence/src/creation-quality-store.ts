import {creationQualityReportSchema,creationQualityReportCommonSchema,type CreationQualityReportV2} from "@onepix/domain";
import type {CreationQualityReportStore} from "@onepix/application";
import {canonicalAgentJson,withAgentRecordLease,writeAgentRecord} from "./agent-record-file.js";
import {readCreationContextEvidence} from "./creation-context-evidence-file.js";
const namespace="creation-quality-reports-v2";
export class FileCreationQualityStore implements CreationQualityReportStore {
 readonly root:string;
 constructor(root:string){this.root=root;}
 get(id:string){return readCreationContextEvidence(this.root,namespace,creationQualityReportCommonSchema.shape.id.parse(id),value=>creationQualityReportSchema.parse(value),value=>value.id);}
 async save(raw:CreationQualityReportV2){
  const report=creationQualityReportSchema.parse(raw);
  return withAgentRecordLease(this.root,namespace,report.id,async()=>{
   const previous=await this.get(report.id);
   if(previous){if(canonicalAgentJson(previous)!==canonicalAgentJson(report))throw Error("quality_report_identity_conflict");return previous;}
   await writeAgentRecord(this.root,namespace,report.id,report);return report;
  });
 }
}
