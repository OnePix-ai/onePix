import {expect,it} from "vitest";
import {BoundedSeriesScriptAdapter} from "../src/creation-adapter.js";
import {compileEpisodeContext} from "@onepix/application";
import {seriesContextFixture} from "../../application/test/series-context-fixture.js";
it.each([undefined,"auto","fast","deep"] as const)("sends the exact bounded prompt with explicit JSON reasoning (%s)",async reasoning_mode=>{
 const f=await seriesContextFixture(),context=await compileEpisodeContext(f.input),requests:any[]=[],adapter=new BoundedSeriesScriptAdapter({task_id:`task_${"a".repeat(26)}`,selection:{provider_id:"fixture",profile_id:`provider_profile_${"p".repeat(26)}`,model_id:"text"},max_output_tokens:4096,...(reasoning_mode?{reasoning_mode}:{}),text:{generate:async request=>{requests.push(request);return{adapter:{id:"fixture",version:"1.0.0"},response_format:"json",response:{screenplay:{schema_version:1,id:"script",revision:0,language:"zh",roles:[{role_id:"A",name:"甲"}],scenes:[{scene_id:"window",heading:"窗边",action:"坐着",utterances:[]}]},requires:[],changes:[]},diagnostics:[]};}}});
 expect(requests).toHaveLength(0);
 const input={schema_version:1 as const,series_id:"series_A",episode_id:"E2",body:context.body,body_digest:context.body_digest,max_input_bytes:context.max_input_bytes,provider_snapshot_digest:"b".repeat(64),input_digest:"c".repeat(64)};await adapter.prepare(input,new AbortController().signal);expect(requests[0].prompt).toBe(context.body);expect(requests[0].prompt).not.toContain("车站东门");expect(requests[0].prompt).not.toContain("ROOT_TRANSCRIPT_SENTINEL");await expect(adapter.prepare({...input,body:input.body+"tamper"},new AbortController().signal)).rejects.toThrow("series_script_body_digest");expect(requests).toHaveLength(1);
 expect(requests[0].reasoning).toEqual({schema_version:1,mode:reasoning_mode??"auto",effort:"high"});
});
