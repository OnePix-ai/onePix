import {expect,it} from "vitest";
import {assertCreationContinuityGraph} from "../src/creation-continuity-graph.js";
import {creationFixture} from "./creation-fixture.js";
it("checks the resolved graph even when the original direct-generation work has no shots",()=>{
 const document=creationFixture();document.shots=[];document.timeline.clips=[];
 expect(()=>assertCreationContinuityGraph(document,["generated_1","generated_2"])).toThrow("creation_continuity_not_ready:declaration_required");
 document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[]};
 expect(()=>assertCreationContinuityGraph(document,["generated_1","generated_2"])).not.toThrow();
});
it("rejects a resolved graph that loses a declared shared shot while retaining single-shot creation",()=>{
 const document=creationFixture();document.continuity={schema_version:1,visual_pins:[],voice_pins:[],requirements:[{id:"look",kind:"style",shot_ids:["shot_1","shot_2"],invariants:"Same illustrated style",visual_inputs:[]}]};
 expect(()=>assertCreationContinuityGraph(document,["generated_1","generated_2"])).toThrow("creation_continuity_not_ready:shot_missing");
 expect(()=>assertCreationContinuityGraph(document,["shot_1","shot_2","shot_3"])).not.toThrow();
 delete document.continuity;expect(()=>assertCreationContinuityGraph(document,["single"])).not.toThrow();
});
