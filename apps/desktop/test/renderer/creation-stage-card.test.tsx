// @vitest-environment happy-dom
import {afterEach,expect,it} from "vitest";
import {cleanup,render,screen} from "@testing-library/react";
import {CreationStageCard} from "../../src/renderer/src/features/tasks/CreationStageCard.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";
afterEach(cleanup);
it.each([
 ["workspace_time_binding_mismatch","Workspace execution time policy mismatch"],
 ["workspace_not_authorized","Workspace access denied"],
 ["workspace_file_not_found","Workspace file or folder not found"],
 ["workspace_operation_timeout","Workspace operation timed out"],
 ["workspace_operation_outcome_unknown","Workspace operation outcome unknown"],
] as const)("explains %s without dropping tool timing", async (workspace_failure, title)=>{
 render(<CreationStageCard stage="brief" revision={14} payload={{
   type:"creation.stage",label:"Action failed",status:"failed",review:false,workspace_failure,
   summary:{operation:"command",tool:"workspace.read",facts:[{kind:"elapsed_ms",value:41876}]},
 }}/>);
 expect(await screen.findByText(title)).toBeTruthy();
 expect(screen.getByLabelText("Operation summary").textContent).toContain("workspace.read · Elapsed 41.9 s");
});
it("requires receipt checks when a historical interruption has no dispatch evidence",async()=>{
 render(<CreationStageCard stage="brief" revision={14} payload={{
   type:"creation.stage",label:"Creation interrupted",status:"yielded",review:false,
   interruption:{schema_version:1,reason:"execution_interrupted",request_status:"unknown"},
 }}/>);
 const alert=await screen.findByRole("alert");
 expect(alert.textContent).toContain("could not confirm");
 expect(alert.textContent).toContain("Trace");
 expect(alert.textContent).not.toMatch(/cancelled|no request|not sent|lease/i);
});
it("identifies an automatic planning model rate limit wait without claiming that it finished",async()=>{
 render(<CreationStageCard stage="brief" revision={1} liveStep payload={{
  type:"creation.stage",label:"Model request retried",status:"running",review:false,rate_limit:{
   schema_version:1,http_status:429,reason:"requests",attempt:1,outcome:"retrying",model_id:"text-1",delay_ms:1500,
  },
 }}/>);
 expect(await screen.findByText(/Planning model rate limit/)).toBeDefined();
 const summary=await screen.findByLabelText("Operation summary");
 for(const text of ["text-1","HTTP 429","1.5 s","retry"]) expect(summary.textContent).toContain(text);
 expect(screen.queryByText("Model request retried")).toBeNull();
});
it("limits a tool result to its identity and two facts with no expandable raw detail",async()=>{
 render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}}><CreationStageCard stage="assets" revision={1} payload={{type:"creation.stage",label:"Action completed",status:"completed",review:false,summary:{operation:"command",tool:"resources.author",facts:[{kind:"outcome",value:"saved"},{kind:"revision",value:2},{kind:"bytes",value:5000}]}}}/></LocaleProvider>);
 const summary=await screen.findByLabelText("操作摘要");expect(summary.textContent).toBe("resources.author · 已保存 · 版本 2");
 expect(summary.textContent).not.toContain("5,000");expect(summary.querySelector("details")).toBeNull();
});
it("labels model context as an estimate rather than actual token usage",async()=>{
 render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async value=>value}}><CreationStageCard stage="brief" revision={1} payload={{type:"creation.stage",label:"Model request started",status:"running",review:false,summary:{operation:"model",facts:[{kind:"resources",value:2},{kind:"input_tokens",value:1200}]}}}/></LocaleProvider>);
 const summary=await screen.findByLabelText("Operation summary");expect(summary.textContent).toContain("2 integrated resources");expect(summary.textContent).toContain("Context ≈ 1,200 tokens");
});
it("labels the current finished run as a partial delivery when series audio is pending",async()=>{
 render(<CreationStageCard stage="final" revision={3} partialSeriesAudio payload={{type:"creation.stage",label:"Creation finished",status:"completed",review:false}}/>);
 expect(await screen.findByText("Partial delivery, audio pending")).toBeDefined();
});
it.each([
 ["declared",524288,"Input budget 524,288 tokens (declared model limit)"],
 ["fallback",90112,"Input budget 90,112 tokens (onePix fallback)"],
] as const)("shows the effective input budget for a %s model window",async(source,input_budget_tokens,expected)=>{
 render(<CreationStageCard stage="brief" revision={1} payload={{type:"creation.stage",label:"Model request started",status:"running",review:false,summary:{operation:"model",facts:[{kind:"resources",value:2},{kind:"input_tokens",value:1200},{kind:"elapsed_ms",value:1500}],context_budget:{source,input_budget_tokens}}}}/>);
 const summary=await screen.findByLabelText("Operation summary");
 expect(summary.textContent).toContain(expected);
 expect(summary.textContent).toContain("Context ≈ 1,200 tokens");
 expect(summary.textContent).toContain("Elapsed 1.5 s");
});
