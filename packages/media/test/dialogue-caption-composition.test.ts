import {expect,it} from 'vitest';
import {artifactRefSchema,resourceRefSchema,shotPerformanceSchema} from '@onepix/domain';
import {creationFixture} from '../../domain/test/creation-fixture.js';
import {planComposition,assessCompositionQuality,type CompositionRasterPlane,type CompositionScene,type CompositionEvidence} from '../src/index.js';
function fixture(){
 const document=creationFixture(),shot=document.shots[0]!;document.shots=[shot];document.timeline.clips=document.timeline.clips.slice(0,1);document.artifacts=document.artifacts.slice(0,1);shot.candidates=[shot.selected_visual!];document.brief.output={...document.brief.output,width:640,height:360,duration_frames:60};shot.duration_frames=60;document.timeline.clips[0]!.duration_frames=60;
 shot.performance=shotPerformanceSchema.parse({schema_version:2,shot_id:shot.id,layout:{id:'room',revision:0,digest:'a'.repeat(64)},visible_instance_ids:[],dialogue_cues:['A1','B2','A3'].map(utterance_id=>({utterance_id,delivery:'off_screen'})),speaker_targets:[],views:[],start_states:[],end_states:[],action:'',gaze:'',axis_id:'axis'});
 shot.dialogue_captions={schema_version:1,cues:['A1','B2','A3'].map((utterance_id,i)=>({utterance_id,text:'same words',start_frame:i*20,duration_frames:20,text_source:'screenplay',timing_source:'clock'}))};
 const task_id='task_fixture',artifact=artifactRefSchema.parse({schema_version:1,id:`art_${'v'.repeat(26)}`,task_id,kind:'video',digest:'b'.repeat(64)});
 const planes:CompositionRasterPlane[]=shot.dialogue_captions.cues.map((cue,i)=>({kind:'raster',id:`plane_${i}`,artifact:artifactRefSchema.parse({...artifact,id:`art_${String(i+3).padStart(26,'0')}`,kind:'image'}),revision:0,start_frame:cue.start_frame,duration_frames:cue.duration_frames,coordinate_space:'scene',text:{measurement_ref:resourceRefSchema.parse({schema_version:1,id:`res_${String(i).padStart(26,'0')}`,task_id,digest:'c'.repeat(64)}),measurement:{schema_version:2,id:`measurement_${i}`,revision:0,renderer_id:'onepix.render-window',renderer_version:'1',work:{id:document.id,revision:document.revision},shot_id:shot.id,utterance_id:cue.utterance_id,role:'caption',content:cue.text,style:document.resource_bindings[0]!.ref,font_digests:['d'.repeat(64)],width:640,height:360,bounds:[{x:20,y:250,width:200,height:20}],safe_area:{x:10,y:10,width:620,height:340},raster_digest:'b'.repeat(64)}}}));
 const scenes:CompositionScene[]=[{shot_id:shot.id,background:'#000000',media:{rect:{x:0,y:0,width:640,height:360},fit:'contain',position:'center',corner_radius_px:0},layers:[{kind:'media'},...planes]}];
 const original=document.artifacts[0]!,sources=[{original:{id:original.id,revision:original.revision,digest:original.digest},artifact:original.content,evidence:{kind:'image' as const,width:640,height:360,orientation:1,pixel_digest:'a'.repeat(64)}}];
 const evidence:CompositionEvidence={schema_version:1,work:{id:document.id,revision:0},video:{width:640,height:360,frames:60,fps:document.brief.output.fps},audio:null,motion:[],sources:[],rasters:planes.map(plane=>({id:plane.id,artifact:plane.artifact,revision:0,measurement_ref:plane.text!.measurement_ref}))};
 return {document,scenes,sources,artifact,evidence,output:{schema_version:1,id:`art_${'z'.repeat(26)}`,task_id,kind:'video'}};
}
it('compiles all A/B/A captions and reports distinct quality targets even when every word and raster digest is identical',()=>{
 const raw=fixture(),job=planComposition({document:raw.document,sources:raw.sources,scenes:raw.scenes,output:raw.output});expect(job.scenes[0]!.layers).toHaveLength(4);expect(job.document.brief.title).toBe('Silent film');
 const text=assessCompositionQuality(raw).filter(row=>row.category==='text-bounds');expect(text.map(row=>[row.targets[0]?.id,row.status])).toEqual([['dialogue:A1','pass'],['dialogue:B2','pass'],['dialogue:A3','pass']]);
});
it.each(['wrong-second','omit-third','extra','swap-identity','wrong-time','historical-measurement'])('rejects %s instead of collapsing caption identities',change=>{
 const raw=fixture(),layers=raw.scenes[0]!.layers,p2=layers[2] as CompositionRasterPlane;
 if(change==='wrong-second'||change==='swap-identity')Object.assign(p2.text!.measurement,{utterance_id:'A1'});
 if(change==='omit-third')layers.pop();
 if(change==='extra')layers.push({...structuredClone(p2),id:'extra'});
 if(change==='wrong-time')p2.start_frame++;
 if(change==='historical-measurement'){Object.assign(p2.text!.measurement,{schema_version:1});Reflect.deleteProperty(p2.text!.measurement,'utterance_id');}
 expect(()=>planComposition({document:raw.document,sources:raw.sources,scenes:raw.scenes,output:raw.output})).toThrow();
 if(change==='omit-third')expect(assessCompositionQuality(raw).find(row=>row.targets[0]?.id==='dialogue:A3')?.status).toBe('not-covered');
 else expect(()=>assessCompositionQuality(raw)).toThrow();
});
