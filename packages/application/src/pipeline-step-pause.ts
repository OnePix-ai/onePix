import type {JsonObject} from "./ports.js";
/** Native stage continuation. The kernel persists this context before asking its authenticated review owner. */
export class PipelineStepPause extends Error {
 readonly context:JsonObject;
 constructor(context:JsonObject){super("Pipeline stage awaits its original review");this.name="PipelineStepPause";this.context=structuredClone(context);}
}
