import {expect,it} from "vitest";
import {assetDefinitionSchema,assetSourceBindingSchema,assetViewSchema,assetInstanceSchema,characterBindingSchema,shotPerformanceSchema} from "../src/index.js";
const digest="a".repeat(64),task_id=`task_${"t".repeat(26)}`,resource={schema_version:1,id:`res_${"r".repeat(26)}`,task_id,digest},media={schema_version:1,id:`art_${"i".repeat(26)}`,task_id,kind:"image",digest};
const definition={schema_version:1,asset_id:"cup",scope:{kind:"global"},revision:1,name:"白色杯子",category:"object",description:"白色陶瓷杯，手柄在主体左侧",invariants:[{id:"material",kind:"material",value:"白色陶瓷",locked:true}],source_binding_ids:["source_cup"]};
it("one generic asset can have two distinct instances and voice revisions never change its appearance",()=>{
 const asset=assetDefinitionSchema.parse(definition),ref={scope:asset.scope,asset_id:asset.asset_id,revision:asset.revision,digest};
 const first=assetInstanceSchema.parse({schema_version:1,instance_id:"cup_a",definition:ref,view_set:{id:"cup_views",revision:1,digest}}),second=assetInstanceSchema.parse({...first,instance_id:"cup_b"});
 expect(first.instance_id).not.toBe(second.instance_id);expect(first.definition).toEqual(second.definition);
 const character=characterBindingSchema.parse({schema_version:1,role_id:"talking_cup",revision:1,instance_id:first.instance_id,voice:{revision:1,selection:{provider_id:"speech",profile_id:"profile",model_id:"model"},voice_id:"voice_a",speed:1}});
 const next=characterBindingSchema.parse({...character,revision:2,voice:{...character.voice!,revision:2,voice_id:"voice_b"}});
 expect(next.instance_id).toBe(character.instance_id);expect(assetDefinitionSchema.parse(definition)).toEqual(asset);
 expect(assetDefinitionSchema.safeParse({...definition,voice:character.voice}).success).toBe(false);
});
it("sources need explicit subject semantics and views use named subject-relative directions",()=>{
 const source={schema_version:1,id:"source_cup",asset_id:"cup",source:media,origin:{kind:"workspace",evidence:resource},image:{width:100,height:100,exif_orientation:1},subject:{kind:"single",authority:"user"},known_view:"front"};
 expect(assetSourceBindingSchema.safeParse(source).success).toBe(true);
 const {subject:_subject,...missing}=source;expect(assetSourceBindingSchema.safeParse(missing).success).toBe(false);
 const view={schema_version:1,id:"cup_left",revision:1,definition:{scope:{kind:"global"},asset_id:"cup",revision:1,digest},angle:"left",projection:"orthographic",framing:"full-subject",media,origin:{kind:"source",binding_id:"source_cup",evidence:resource}};
 expect(assetViewSchema.safeParse(view).success).toBe(true);expect(assetViewSchema.safeParse({...view,angle:"mirror-front"}).success).toBe(false);
});

it("a scene-only silent shot does not require a fabricated foreground instance",()=>{
 expect(shotPerformanceSchema.safeParse({schema_version:2,shot_id:"empty_room",layout:{id:"room",revision:1,digest},visible_instance_ids:[],dialogue_cues:[],speaker_targets:[],views:[],start_states:[],end_states:[],action:"光线扫过空桌面",gaze:"",axis_id:"window_axis"}).success).toBe(true);
});
