import {relativeArtifactPathSchema,type ArtifactRecord,type ArtifactRef} from "@onepix/domain";
import {speechFormatSchema,type SpeechFormat} from "@onepix/model-ports";

/** Native speech writes own a distinct path even when their bytes are identical. */
export function speechArtifactPath(artifactId:string,format:SpeechFormat){
 return relativeArtifactPathSchema.parse(`speech/${artifactId}.${speechFormatSchema.parse(format)}`);
}

/** Prefer the exact native identity; older unbound results still require SHA uniqueness. */
export function speechArtifactRecordCandidates(records:readonly ArtifactRecord[],artifact:ArtifactRef,format:SpeechFormat):readonly ArtifactRecord[]{
 const exact=records.filter(record=>record.path===speechArtifactPath(artifact.id,format));
 const candidates=exact.length>0?exact:records;
 const matches=candidates.filter(record=>record.task_id===artifact.task_id&&record.kind===artifact.kind&&record.sha256===artifact.digest);
 return exact.length>0&&matches.length!==exact.length?[]:matches;
}
