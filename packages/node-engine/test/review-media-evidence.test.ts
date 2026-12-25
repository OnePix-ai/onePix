import { expect, it } from "vitest";
import * as review from "../src/internal/utility/task-session/review-media-evidence.js";

const project = (input:unknown) => review.projectReviewEvidence(input);
const privateData = {source:{path:"/Users/private/example.mov"},artifact:{id:"art_private"},
  native_ref:{id:"private_ref"},provider_profile:"private_profile"};

it("prioritizes take, continuity and cut observations over long text and excludes ownership data",()=>{
  const coverage={kind:"sampled-video",sample_count:3,complete:false};
  const comparison={comparison_index:0,status:"prefer-candidate",explanation:"Blue coat",primary_indices:[0],candidate_indices:[2]};
  const transition={cut_frame:20,left_shot_id:"a",right_shot_id:"b",status:"concern",explanation:"Cup jumps"};
  const observation={requirement_id:"jacket",dimension:"clothing",sample_indices:[],status:"unavailable",explanation:"Unseen"};
  const result=project({...privateData,mode:"video",text:"Long transcript".repeat(1200),coverage:{...coverage,...privateData},
    video:{...privateData,comparisons:[{...comparison,...privateData}],continuity:{observations:[observation]},
      transitions:[transition],decoded_frames:144,frame_range:{start_frame:4,end_frame:24}}});
  expect(result).toMatchObject({mode:"video",coverage,truncated:true,video:{comparisons:[comparison],decoded_frames:144,
    transitions:[transition],continuity:{observations:[observation]},frame_range:{start_frame:4,end_frame:24}}});
  expect(JSON.stringify(result)).not.toContain("private");
});

it("keeps the actual cue window, audio measurements and limits while withholding signed URLs and paths",()=>{
  const signal={start_sample:4,end_sample:144,fully_covered:false,digital_silence:true,peak_dbfs:null,rms_dbfs:null};
  const result=project({...privateData,mode:"transcription",coverage:{kind:"audio-interval",complete:false},
    text:"https://private.example/upload?token=private",
    audio_range:{...privateData,caption_text_comparison:"not-assessed",transcript_timing:"untimed",
      authored_caption_count:1,authored_captions:[{shot_id:"a",start_frame:1,end_frame:20,text:"/Users/private/movie",signal:{...signal,...privateData}}]}});
  expect(result).toMatchObject({mode:"transcription",coverage:{complete:false},audio_range:{
    caption_text_comparison:"not-assessed",transcript_timing:"untimed",authored_captions:[{shot_id:"a",signal}]}});
  expect(JSON.stringify(result)).not.toContain("private");
});

it("keeps unsampled shot ids and prioritizes actual concerns over earlier passing checks",()=>{
  const requirements=[{id:"cast",invariants:"private instruction",uncovered_shot_ids:["shot_8","shot_9"]}];
  const observations=[...Array(6).fill({status:"consistent"}),{status:"concern",requirement_id:"jacket"}];
  const result=project({mode:"video",coverage:{kind:"sampled-video",complete:false},video:{continuity:{requirements,observations}}});
  expect(result).toMatchObject({truncated:true,video:{continuity:{
    requirements:[{id:"cast",uncovered_shot_ids:["shot_8","shot_9"]}],
    observations:expect.arrayContaining([{status:"concern",requirement_id:"jacket"}]),
  }}});
  expect(JSON.stringify(result)).not.toContain("private");
});

it("withholds source paths, access tokens and handles embedded in otherwise allowed media descriptions",()=>{
  for(const text of ["来源：/Users/private/shot.mp4","片源：C:\\private\\take.mov","art_"+"a".repeat(26),"API_KEY=private"]){
    const result=project({mode:"vision",text,coverage:{kind:"image",complete:true}});
    expect(result).toMatchObject({mode:"vision",coverage:{kind:"image"},truncated:true});
    expect(JSON.stringify(result)).not.toContain("private");
    expect(result).not.toHaveProperty("text");
  }
});

it("enforces the serialized limit on escapes and large collections without implying a complete review",()=>{
  const result=project({mode:"video",text:"台词".repeat(800),coverage:{kind:"sampled-video",complete:false},
    video:{continuity:{observations:Array(128).fill({status:"concern",explanation:"\n\"".repeat(400)})}}});
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(2200);
  expect(result).toMatchObject({truncated:true,coverage:{complete:false}});
  expect(project({mode:"audio-levels",start_ms:1200,end_ms:1400,rms_dbfs:null,...privateData}))
    .toEqual({mode:"audio-levels",start_ms:1200,end_ms:1400,rms_dbfs:null});
  expect(project({mode:"document",text:"private"})).toEqual({status:"unavailable"});
  expect(project(undefined)).toEqual({status:"unavailable"});
});

it("labels only the exact current export across the analysis and inspection projections",()=>{
  const current={schema_version:1,task_id:"task_export",kind:"video",id:"art_"+"a".repeat(26),digest:"a".repeat(64)};
  const analysis=(artifact:unknown)=>({mode:"transcription",source:{source:{kind:"composition-publication",artifact}}});
  expect(review.projectReviewSource(analysis(current),current)).toBe("current_export");
  expect(review.projectReviewSource({mode:"video-properties",artifact:current},{...current})).toBe("current_export");
  for(const edit of [{task_id:"task_other"},{kind:"audio"},{digest:"b".repeat(64)},{id:"art_"+"b".repeat(26)}]){
    expect(review.projectReviewSource(analysis({...current,...edit}),current)).toBe("reference");
  }
  expect(review.projectReviewSource({mode:"vision",artifact:{...current,kind:"image"}},{...current,kind:"image"})).toBe("reference");
  expect(review.projectReviewSource({artifact:{...current,digest:"bad"}},current)).toBe("unknown");
  expect(review.projectReviewSource({...analysis(current),artifact:{...current,kind:"audio"}},current)).toBe("unknown");
  expect(review.projectReviewSource(analysis(current),undefined)).toBe("unknown");
  expect(review.projectReviewSource({source:{target:current}},current)).toBe("unknown");
});
