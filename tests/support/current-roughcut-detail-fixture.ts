import {createHash} from "node:crypto";
import {canonicalCreationValue} from "@onepix/application";
import {readFile} from "node:fs/promises";
import {videoCreationDocumentSchema} from "@onepix/domain";
import {taskSessionDetailViewSchema,type TaskSessionDetailViewV1} from "@onepix/contracts";
/** Current-contract unit data using the captured review's content; this is not fresh product-entry/release evidence. */
export async function currentRoughCutDetailFixture():Promise<TaskSessionDetailViewV1>{const source=JSON.parse(await readFile("tests/fixtures/product-entry/interactive02-roughcut-review.json","utf8")),document=videoCreationDocumentSchema.parse({...source.creation_document,schema_version:2,work_kind:"video"}),quality=source.creation.quality_report;return taskSessionDetailViewSchema.parse({...source,creation_document:document,creation:{...source.creation,schema_version:2,quality_report:{...quality,report:{...quality.report,schema_version:2,subject:"video",policy_version:"quality-v2",work:{...quality.report.work,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex")}}}}});}
