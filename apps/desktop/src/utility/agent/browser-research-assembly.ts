import { randomBytes } from "node:crypto";
import { BrowserResearchBridgeClient, type BrowserResearchClientTimer } from "./browser-research-client.js";
import { creatorResearchActionTimeoutMs, creatorResearchTransportGraceMs } from "../../shared/creator-research-limits.js";
/** The desktop production assembly, also used by controlled Electron fixtures. */
export function createDesktopBrowserResearchClient(timer?:BrowserResearchClientTimer){
 return new BrowserResearchBridgeClient({nextRequestId:()=>`browser_${randomBytes(16).toString("hex")}`,timeoutMs:30000,creatorTimeoutMs:action=>creatorResearchActionTimeoutMs(action)+creatorResearchTransportGraceMs,...(timer?{timer}:{})});
}
