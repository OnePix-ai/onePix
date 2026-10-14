import {expect,it}from"vitest";
import {remainingScenarioObservation}from"./support/scenario-observation.js";
const originalStart=Date.parse("2026-10-07T16:29:11.897Z"),createCompleted=Date.parse("2026-10-07T16:30:01.599Z"),originalPublication=Date.parse("2026-10-07T16:38:45.664Z");
it("accounts for the whole source-to-kernel scenario rather than one300s operation",()=>{
 const future=remainingScenarioObservation(originalStart,createCompleted,1290000,90000);
 expect(createCompleted+future).toBeGreaterThan(originalPublication);
 expect(createCompleted+future).toBe(originalStart+1200000);
 const old=remainingScenarioObservation(originalStart,createCompleted,570000,90000);
 expect(createCompleted+old).toBeLessThan(originalPublication);
});
it("retains one original clock across operations and preserves the final90s reserve",()=>{
 const first=remainingScenarioObservation(originalStart,createCompleted,1290000,90000),later=remainingScenarioObservation(originalStart,createCompleted+60000,1290000,90000);
 expect(later).toBe(first-60000);expect(createCompleted+60000+later+90000).toBe(originalStart+1290000);
});
it("refuses exhausted or invalid observation clocks instead of issuing another operation",()=>{
 expect(()=>remainingScenarioObservation(originalStart,originalStart+1200000,1290000,90000)).toThrow("budget_exhausted");
 expect(()=>remainingScenarioObservation(originalStart,originalStart-1,1290000,90000)).toThrow("clock_invalid");
 expect(()=>remainingScenarioObservation(originalStart,NaN,1290000,90000)).toThrow("clock_invalid");
});
