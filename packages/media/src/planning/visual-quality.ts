import {CompositionError,compositionLimits,decodedVisualEvidenceSchema,type DecodedVisualEvidence} from "../contracts/composition.js";

/** Spatially downsampled decoded luminance is evidence of low information, never artistic invalidity. */
export function inspectDecodedLuminance(input:{bytes:Uint8Array;clock:readonly {pts:string;duration:string}[];time_base:{numerator:number;denominator:number};output_digest:string;expected_frames:number;width:number;height:number}):DecodedVisualEvidence {
 const {bytes,clock,expected_frames,width,height}=input;
 if(!Number.isInteger(expected_frames)||expected_frames<1||expected_frames>compositionLimits.maxFrames||!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>64||height>64)throw new CompositionError("LIMIT",[],"Decoded visual inspection exceeds capacity");
 const pixels=width*height;
 if(bytes.length!==expected_frames*pixels||clock.length!==expected_frames)throw new CompositionError("OUTPUT_INVALID",[],"Decoded visual coverage is incomplete");
 const frames:DecodedVisualEvidence["frames"]=[],intervals:DecodedVisualEvidence["intervals"]=[];
 for(let frame=0;frame<expected_frames;frame++){
  const timing=clock[frame]!;
  if(!/^-?\d{1,19}$/u.test(timing.pts)||!/^\d{1,19}$/u.test(timing.duration)||BigInt(timing.duration)<=0n||frame>0&&BigInt(timing.pts)!==BigInt(clock[frame-1]!.pts)+BigInt(clock[frame-1]!.duration))throw new CompositionError("OUTPUT_INVALID",[],"Decoded visual clock is invalid");
  let sum=0,square=0;for(let pixel=0;pixel<pixels;pixel++){const value=bytes[frame*pixels+pixel]!;sum+=value;square+=value*value;}
  const mean=sum/pixels,variance=Math.max(0,square/pixels-mean*mean);
  frames.push({pts:timing.pts,duration_ticks:timing.duration,mean,variance});
  const classification=mean<=12?"dark":variance<=4?"low-information":undefined;
  if(!classification)continue;
  const end_pts=String(BigInt(timing.pts)+BigInt(timing.duration)),previous=intervals.at(-1);
  if(previous?.classification===classification&&previous.end_frame===frame){previous.end_frame=frame+1;previous.end_pts=end_pts;}
  else intervals.push({start_frame:frame,end_frame:frame+1,start_pts:timing.pts,end_pts,classification,status:"concern"});
 }
 return decodedVisualEvidenceSchema.parse({schema_version:1,policy_version:"decoded-luminance-v1",output_digest:input.output_digest,time_base:input.time_base,sample_width:width,sample_height:height,thresholds:{dark_mean:12,low_information_variance:4},coverage:{kind:"full-decoded-clock",examined_frames:expected_frames,total_frames:expected_frames},frames,intervals});
}
