import { isSecretBearingString } from "@onepix/agent-contracts";
import { artifactRefSchema } from "@onepix/domain";
import { z } from "zod";

const reviewSource = z.object({
  artifact:artifactRefSchema.optional(),
  source:z.object({source:z.object({artifact:artifactRefSchema})}).optional(),
});

/** Inspect and analyze expose different proof locations. Never forward a
 * reference to a child or infer an export from matching bytes alone. */
export function projectReviewSource(output:unknown,currentOutput:unknown): "current_export" | "reference" | "unknown" {
  const origin=reviewSource.safeParse(output),current=artifactRefSchema.safeParse(currentOutput);
  if(!origin.success||!current.success)return "unknown";
  const {artifact,source}=origin.data;
  if(artifact&&source)return "unknown";
  const ref=artifact??source?.source.artifact;
  if(!ref)return "unknown";
  const expected=current.data;
  return ref.kind==="video"&&expected.kind===ref.kind&&ref.task_id===expected.task_id&&
    ref.id===expected.id&&ref.digest===expected.digest?"current_export":"reference";
}

const count = z.number().int().nonnegative();
const level = z.number().max(0).nullable();
const identifier = z.string().max(128).regex(/^[A-Za-z0-9_:-]+$/u);
const indices = z.array(count).max(12);
const levels = { peak_dbfs: level, rms_dbfs: level };
const span = { start_sample: count, end_sample: count };
const shot = { start_frame: count, end_frame: count };
const caption = z.object({
  shot_id: identifier, ...shot, text: z.string(),
  signal: z.object({ ...span, ...levels, fully_covered:z.boolean(), digital_silence:z.boolean() }).partial(),
}).partial();
const assessment = { status: identifier, explanation: z.string() };
const coverage = z.object({ kind: identifier, sample_count: count, complete: z.boolean() }).partial();

// A journal observation may contain artifact handles, source proofs, paths and
// model metadata. Project only the media measurements and editorial evidence.
const observation = z.object({
  mode: z.enum(["video","vision","transcription","audio-levels","video-properties"]),
  coverage: coverage.optional(),
  confidence: z.literal("unknown").optional(),
  start_ms: count.optional(), end_ms: count.optional(), duration_ms: count.optional(),
  sample_rate: count.optional(), sample_count: count.optional(),
  longest_digital_silence_samples: count.optional(), sample_peak_dbfs: level.optional(), rms_dbfs: level.optional(),
  audio: z.object({ channels:count, sample_rate:count }).partial().nullable().optional(),
  audio_range: z.object({
    ...levels, range:z.object({...span,sample_rate:count}).partial(), transcript_timing: identifier,
    caption_text_comparison:identifier, authored_caption_count:count, authored_captions:z.array(caption).max(32),
  }).partial().optional(),
  video: z.object({
    width:count, height:count, decoded_frames:count, frame_range:z.object(shot),
    comparisons:z.array(z.object({ ...assessment, comparison_index:count, primary_indices:indices, candidate_indices:indices }).partial()).max(3),
    transitions:z.array(z.object({ ...assessment, cut_frame:count, left_shot_id:identifier, right_shot_id:identifier }).partial()).max(6),
    continuity:z.object({
      requirements:z.array(z.object({id:identifier,uncovered_shot_ids:z.array(identifier).max(64)})).max(64),
      observations:z.array(z.object({ ...assessment, requirement_id:identifier, dimension:identifier, sample_indices:indices }).partial()).max(128),
    }).partial(),
  }).partial().optional(),
  text:z.string().optional(), text_truncated:z.boolean().optional(), description:z.string().optional(),
});

const sensitive = /(?:https?:\/\/|file:\/\/|[A-Za-z]:[\\/]|(?:^|[\s：:="(\[])(?:\/|~\/|\\\\)|(?:art|res|task|provider_profile)_[a-z0-9]{26}|-----BEGIN|(?:密钥|密码|令牌|api[_ -]?key|authorization|secret|password|token)\s*[：:=])/iu;

export function isPrivateReviewField(value:string) {
  return isSecretBearingString(value) || sensitive.test(value);
}

export function projectReviewEvidence(value:unknown): unknown {
  const parsed=observation.safeParse(value);
  if(!parsed.success) return {status:"unavailable"};
  const {description,text,...data}=parsed.data;
  const priority=(status:string|undefined)=>status==="concern"?0:status==="unavailable"?1:2;
  data.video?.continuity?.requirements?.sort((a,b)=>b.uncovered_shot_ids.length-a.uncovered_shot_ids.length);
  data.video?.continuity?.observations?.sort((a,b)=>priority(a.status)-priority(b.status));
  data.video?.transitions?.sort((a,b)=>priority(a.status)-priority(b.status));
  // Preserve each group and its evidence limits before allocating extra prose.
  // Serialize only whole objects so escaping cannot yield invalid JSON excerpts.
  for(const [limit,characters] of [[4,160],[2,96],[1,48],[0,0]] as const){
    let truncated=data.text_truncated===true;
    const current={...data,...(text||description?{text:text||description}:{})};
    const preview=JSON.stringify(current,(key,field:unknown)=>{
      if(Array.isArray(field)&&field.length>limit&&(typeof field[0]==="object"||key==="uncovered_shot_ids")){
        truncated=true;
        return field.slice(0,limit);
      }
      if(typeof field!=="string")return field;
      if(isPrivateReviewField(field)){
        truncated=true;
        return undefined;
      }
      if((key==="text"||key==="explanation")&&field.length>characters){
        truncated=true;
        return Array.from(field).slice(0,characters).join("");
      }
      return field;
    });
    if(preview.length+20<=2200)return {...JSON.parse(preview),...(truncated?{truncated:true}:{})};
  }
  return {status:"unavailable",truncated:true};
}
