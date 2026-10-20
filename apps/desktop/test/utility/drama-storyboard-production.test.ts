import {expect,it} from "vitest";
import {dramaStoryboardHostFixture} from "./drama-storyboard-host-fixture.js";
import {NativeDramaStoryboardOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-production.js";
const signal=new AbortController().signal;
it("generates three actual storyboards with the exact selected instance and scene references and replays without paid calls",async()=>{
 const {f,options,owner}=await dramaStoryboardHostFixture(),result=await owner.produce(f.f.f.f.admission,signal);expect(result.storyboards).toHaveLength(3);expect(result.references.map(row=>row.value.inputs.length)).toEqual([3,2,2]);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);const actual=f.f.f.requests.slice(7) as {inputs:unknown[];prompt:string}[];expect(actual.map(row=>row.inputs.length)).toEqual([3,2,2]);expect(actual[0]!.prompt).toContain("person_A");expect(actual[0]!.prompt).toContain("person_B");expect(actual[0]!.prompt).toContain("window_table");expect(await new NativeDramaStoryboardOwner(options).produce(f.f.f.f.admission,signal)).toEqual(result);expect(f.f.f.submits()).toBe(10);expect(f.requests).toHaveLength(2);
 const record=f.options.manifest.resolve(result.storyboards[1]!.media)!;f.f.f.records.get(record.path)!.sha256="f".repeat(64);await expect(owner.produce(f.f.f.f.admission,signal)).rejects.toThrow();expect(f.f.f.submits()).toBe(10);
});
