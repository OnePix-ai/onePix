import type {FullPipelineCompositionPort} from "@onepix/pipelines";

/** Keep the production owner late-bound; new optional owner hooks must also be wired here. */
export function createDeferredFullPipelineCompositionPort(resolve:()=>FullPipelineCompositionPort|undefined):Required<FullPipelineCompositionPort>{
 return {
  prepare(taskId,signal){const host=resolve();if(!host?.prepare)throw Error("Original-run style preparation is not initialized");return host.prepare(taskId,signal);},
  materialize(request,signal){const host=resolve();if(!host?.materialize)throw Error("Original-run materialization is not initialized");return host.materialize(request,signal);},
  verifyPublication(request,signal){const host=resolve();if(!host?.verifyPublication)throw Error("Original-run publication verifier is not initialized");return host.verifyPublication(request,signal);},
  resolveStylePlan(request,signal){const host=resolve();if(!host?.resolveStylePlan)throw Error("Original-run style plan resolver is not initialized");return host.resolveStylePlan(request,signal);},
  recordStyleExecution(request,signal){const host=resolve();if(!host?.recordStyleExecution)throw Error("Original-run style execution owner is not initialized");return host.recordStyleExecution(request,signal);},
  resolveFinalTiming(request,signal){const host=resolve();if(!host?.resolveFinalTiming)throw Error("Original-run final timing owner is not initialized");return host.resolveFinalTiming(request,signal);},
  compose(request,signal){const host=resolve();if(!host)throw Error("Original-run composition host is not initialized");return host.compose(request,signal);},
 };
}
