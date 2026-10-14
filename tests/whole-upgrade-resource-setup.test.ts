import {expect,it} from "vitest";
import {settingsResourceRequestSchema} from "@onepix/contracts";
import {automaticKinds,automaticMarker,saveAutomaticSource} from "./e2e/support/whole-upgrade-resource-setup.js";
it.each(automaticKinds)("uses the current public owner save schema and exact full %s guidance",kind=>{
 const action=saveAutomaticSource(kind);expect(settingsResourceRequestSchema.safeParse({target:{kind:"workspace"},action}).success).toBe(true);expect(JSON.stringify(action)).toContain(automaticMarker(kind));expect(action).toMatchObject({id:`entry.automatic.${kind}`,expected_revision:null});
});
