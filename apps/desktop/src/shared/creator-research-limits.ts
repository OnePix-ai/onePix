/** Trusted action policy shared by Main admission and the production bridge assembly. */
export { creatorResearchActionTimeoutMs } from "@onepix/domain";
// Transport includes bounded admission/receipt overhead. Main's original persisted
// deadline (possibly shorter due to remaining budget) always ends execution first.
export const creatorResearchTransportGraceMs=30000;
