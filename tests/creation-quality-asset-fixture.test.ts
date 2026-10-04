import {resourceRefSchema,templateBundleRefSchema} from "@onepix/domain";
import {expect,it} from "vitest";
import {resolveAssetShotStrategy} from "@onepix/application";
import {assetContinuityInput,pcmFixture} from "./visual/fixtures/creation-quality-asset-fixture.js";
it("keeps original source and previous-tail strategy with distinct multipart speech",()=>{
 const source={schema_version:1 as const,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:"a".repeat(64)},selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"model"},bundle={id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)};
 const input=assetContinuityInput([resourceRefSchema.parse(source),resourceRefSchema.parse({...source,id:`res_${"b".repeat(26)}`})],selection,selection,selection,templateBundleRefSchema.parse(bundle));
 expect(resolveAssetShotStrategy(input.assets[0]!,input.authoring!.shots![0],input.animation)).toMatchObject({kind:"animate",reference:"source"});
 expect(resolveAssetShotStrategy(input.assets[1]!,input.authoring!.shots![1],input.animation)).toMatchObject({kind:"animate",reference:"previous_tail"});
 expect(input.authoring?.output).toMatchObject({width:320,height:568,duration_frames:120});
 expect(input.speech).toMatchObject({voice_id:"quality-voice",speed:1});
 const bytes=pcmFixture(1,440);expect(bytes.toString("ascii",0,4)).toBe("RIFF");expect(bytes.readUInt32LE(40)).toBe(96000);expect(bytes.length).toBe(96044);expect(bytes.readInt16LE(46)).not.toBe(0);
});

it("preserves explicit original workflow selections without treating them as direct speech",()=>{
 const source=resourceRefSchema.parse({schema_version:1,id:`res_${"a".repeat(26)}`,task_id:"task_original",digest:"a".repeat(64)}),selection={provider_id:"fixture",profile_id:`provider_profile_${"a".repeat(26)}`,model_id:"model"},input=assetContinuityInput([source,{...source,id:`res_${"b".repeat(26)}`}],selection,{...selection,workflow_id:"original-video"},{...selection,workflow_id:"original-speech"},templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)}));
 expect(input.speech).toMatchObject({mode:"workflow",selection:{workflow_id:"original-speech"}});expect(input.authoring?.shots?.[1]?.animation).toMatchObject({selection:{workflow_id:"original-video"},reference:"previous_tail"});
});
