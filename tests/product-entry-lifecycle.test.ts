import {readFileSync} from "node:fs";
import {it,expect} from "vitest";
import {resourceLifecycle} from "./e2e/fixtures/product-entry-lifecycle.js";
const saved=JSON.parse(readFileSync(new URL("./fixtures/product-entry-skill-observations.json",import.meta.url),"utf8"));
it("ends the requested Skill preparation message after its actual full read and validates only on the following request",()=>{
 const lifecycle=resourceLifecycle("skill","publication");
 const envelope={conversation:[{role:"user",text:"Exercise the complete resource lifecycle for skill, Prepare publication only"}],available_tools:["resources.list","resources.skill.mutate","resources.read","resources.get-default","resources.resolve"].map(id=>({tool:{id,version:"1.0.0"}})),evidence:{observations:[] as typeof saved.observations}};
 let decision=lifecycle.decide(envelope);
 for(const observation of saved.observations){envelope.evidence.observations.push(observation);decision=lifecycle.decide(envelope);}
 expect(decision).toMatchObject({type:"reply",assistant_message:`Prepared skill source. I fully read: ${lifecycle.marker} Validation and publication await your next request; the current work and review are unchanged.`});
 const originalRef=lifecycle.ref;
 envelope.conversation.push({role:"user",text:"Exercise the complete resource lifecycle for skill, Continue publication"});
 expect(lifecycle.decide(envelope)).toMatchObject({type:"command",tool:{id:"resources.skill.mutate"},input:{action:"validate",expected_revision:1}});
 expect(lifecycle.ref).toEqual(originalRef);expect(lifecycle.observed).toHaveLength(4);
});
