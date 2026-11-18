import {expect,it} from "vitest";
import {projectSeriesProgress} from "../../../../packages/node-engine/src/internal/utility/series/work-view.js";
it("projects only authenticated shot slots and bounded typed production progress, rejecting arbitrary detail and foreign shots",()=>{const event=(detail:string)=>({schema_version:1,type:"stage.progress",stage:"produce_assets",detail} as never);expect(projectSeriesProgress([event(JSON.stringify({kind:"production-node",shot_id:"S2",operation:"lip-sync"}))],["S1","S2","S3"])).toEqual({shot_id:"S2",shot_number:2,operation:"lip-sync"});for(const detail of ["/private/secret.mp4",JSON.stringify({kind:"production-node",shot_id:"foreign",operation:"video"}),JSON.stringify({kind:"production-node",shot_id:"S2",operation:"video",path:"/private/secret"}),JSON.stringify({kind:"production-node",shot_id:"S2",operation:"call secret provider"})])expect(projectSeriesProgress([event(detail)],["S1","S2","S3"])).toBeUndefined();});

it("reports only the verified prior shot count within the admitted series episode", () => {
  const event = (shot: string, completed: number) => ({
    type: "stage.progress", stage: "produce_assets",
    detail: JSON.stringify({kind: "production-node", shot_id: shot, operation: "video", completed_shots: completed}),
  } as never);
  expect(projectSeriesProgress([event("S2", 1)], ["S1", "S2", "S3"])).toMatchObject({completed_shots: 1, total_shots: 3});
  expect(projectSeriesProgress([event("S2", 3)], ["S1", "S2", "S3"])).toBeUndefined();
});
