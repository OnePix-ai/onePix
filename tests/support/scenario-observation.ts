/** Test observation only: use one original scenario clock and reserve its postconditions. */
export function remainingScenarioObservation(startedAt:number,now:number,scenarioMs:number,postconditionMs:number):number{
 if(![startedAt,now,scenarioMs,postconditionMs].every(Number.isFinite)||now<startedAt||scenarioMs<=0||postconditionMs<0)throw Error("scenario_observation_clock_invalid");
 const remaining=scenarioMs-(now-startedAt)-postconditionMs;
 if(remaining<=0)throw Error("scenario_observation_budget_exhausted");
 return remaining;
}
