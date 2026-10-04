import {expect,it} from "vitest";
import {createCreationArtifactVerifier} from "../../src/utility/task-session/creation-artifact-verifier.js";
it("verifies waiting phase artifacts through the durable publication owner before a missing volatile registry",async()=>{
 let verified=0,registry=0;const ref={task_id:"task_original"};
 const verify=createCreationArtifactVerifier({entry:{sessions:{get:async()=>({session:{},document:{revision:3}})},dependencies:{phasePreview:async()=>{verified++;return true;}}},workspaces:{load:async()=>({})},workspace:async()=>undefined,research:async()=>undefined,manifest:{resolve:()=>{registry++;throw Error("not a registry artifact");}},artifacts:{get:async()=>undefined}} as never);
 expect(await verify("task_session_original" as never,ref as never)).toBe(ref);expect(verified).toBe(1);expect(registry).toBe(0);
});
it("rejects a foreign scope before publication reads and an unknown same-scope artifact",async()=>{
 const base={entry:{sessions:{get:async()=>({session:{project_id:"project_a"},document:{revision:1}})},dependencies:{phasePreview:async()=>false},verifyOriginalFinalArtifact:async()=>false},workspaces:{load:async()=>({project_id:"project_b"})},workspace:async()=>undefined,research:async()=>undefined,manifest:{resolve:()=>undefined},artifacts:{get:async()=>undefined}};
 await expect(createCreationArtifactVerifier(base as never)("session" as never,{task_id:"task"} as never)).rejects.toThrow("scope_mismatch");
 base.workspaces.load=async()=>({project_id:"project_a"});await expect(createCreationArtifactVerifier(base as never)("session" as never,{task_id:"task"} as never)).rejects.toThrow("artifact_unavailable");
});

it("retains an explicit historical preview revision through the exact phase owner",async()=>{
 const seen:number[]=[],ref={task_id:"task_original"};
 const verify=createCreationArtifactVerifier({entry:{sessions:{get:async()=>({session:{},document:{revision:4}})},dependencies:{phasePreview:async(_id:string,revision:number)=>{seen.push(revision);return revision===2;}},verifyOriginalFinalArtifact:async()=>false},workspaces:{load:async()=>({})},workspace:async()=>undefined,research:async()=>undefined,manifest:{resolve:()=>undefined},artifacts:{get:async()=>undefined}} as never);
 expect(await verify("task_session_original" as never,ref as never,2)).toBe(ref);expect(seen).toEqual([2]);
 await expect(verify("task_session_original" as never,ref as never,1)).rejects.toThrow("artifact_unavailable");
 await expect(verify("task_session_original" as never,ref as never)).rejects.toThrow("artifact_unavailable");expect(seen).toEqual([2,1,4]);
});
