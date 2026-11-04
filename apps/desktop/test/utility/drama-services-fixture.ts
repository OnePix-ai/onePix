import type {NativeShortDramaOptions} from "../../../../packages/node-engine/src/internal/utility/short-drama/services.js";

/** Preflight/history-only fixtures have no generation authority and must fail closed if generation is entered. */
export const unavailableDramaGenerationAuthority:NativeShortDramaOptions["authenticateGeneration"]=async()=>{
 throw Error("controlled_fixture_generation_not_authorized");
};
