/** Trusted action policy shared by Main admission and the production bridge assembly. */
export function creatorResearchActionTimeoutMs(action:string):number{
 return ["browser.open","browser.follow","browser.back","browser.click","browser.download"].includes(action)?300000:60000;
}
// Transport includes bounded admission/receipt overhead. Main's original persisted
// deadline (possibly shorter due to remaining budget) always ends execution first.
export const creatorResearchTransportGraceMs=30000;
