// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProviderModelCapabilityControl } from "../src/renderer/src/features/settings/ProviderModelCapabilityControl.js";
afterEach(cleanup);
it("requires an explicit action, shows bound status, and targets the exact selected model",()=>{
 const verify=vi.fn();
 render(<><ProviderModelCapabilityControl disabled={false} models={[{model_id:"future-model",planning_capability:"unknown"},{model_id:"proven-model",planning_capability:"supported"}]} onVerify={verify}/></>);
 expect(verify).not.toHaveBeenCalled();
 expect(screen.getByText(/one small model call/i)).toBeTruthy();
 expect(screen.getByRole("status").textContent).toBe("Pending verification");
 fireEvent.change(screen.getByLabelText("Model to verify"),{target:{value:"proven-model"}});
 expect(screen.getByRole("status").textContent).toBe("Planning supported");
 fireEvent.click(screen.getByRole("button",{name:"Verify planning capability"}));
 expect(verify).toHaveBeenCalledExactlyOnceWith("proven-model");
});
it("prevents concurrent verification and follows a removed model selection",()=>{
 const verify=vi.fn();
 const ui=(disabled:boolean,models:{model_id:string}[])=><><ProviderModelCapabilityControl disabled={disabled} models={models} onVerify={verify}/></>;
 const view=render(ui(true,[{model_id:"old"}]));
 expect(screen.getByRole("button",{name:"Verify planning capability"}).hasAttribute("disabled")).toBe(true);
 view.rerender(ui(false,[{model_id:"replacement"}]));
 fireEvent.click(screen.getByRole("button",{name:"Verify planning capability"}));
 expect(verify).toHaveBeenCalledExactlyOnceWith("replacement");
});
it("sends one explicitly authorized exact-model request from the existing saved card and reloads native status",async()=>{
 const {ProviderProfileCard}=await import("../src/renderer/src/features/settings/ProviderProfileCard.js");
 const {createProfileFromTemplate,providerTemplateById,modelCapabilityFingerprint}=await import("@onepix/provider-adapters");
 const {rendererProviderTemplateSchema}=await import("@onepix/contracts");
 const {sanitizeProviderProfileForRenderer}=await import("../src/main/provider-profile-projection.js");
 const template=providerTemplateById("oneapi");
 const base=createProfileFromTemplate({alias:"Gateway",profile_id:`provider_profile_${"p".repeat(26)}`,template_id:"oneapi"});
 const native={...base,enabled:true,models:[{...base.models[0]!,model_id:"vendor/future-model",verified:true}]};
 const before=sanitizeProviderProfileForRenderer(native,template);
 const observation={schema_version:1 as const,feature:"json_object" as const,state:"supported" as const,source:"probe" as const,execution_fingerprint:modelCapabilityFingerprint(native,native.models[0]!),observed_at:"2026-10-22T16:00:00.000Z",reason:"verified-json-object" as const};
 const after=sanitizeProviderProfileForRenderer({...native,models:[{...native.models[0]!,capability_observations:[observation]}]},template);
 const probe=vi.fn(async()=>({schema_version:1,profile_id:before.profile_id,model_id:"vendor/future-model",snapshot_id:`provider_snapshot_${"a".repeat(64)}`,observation}));
 const settings=vi.fn(async()=>({profiles:[after]}));
 const changed=vi.fn();
 const api={providers:{probeModelCapabilities:probe,settings}} as unknown as Window["onePix"];
 render(<ProviderProfileCard api={api} beginOperation={()=>1} expanded finishOperation={vi.fn()} isOperationCurrent={()=>true} onChanged={changed} onRemoved={vi.fn()} onToggle={vi.fn()} onWorkflowCatalogChanged={vi.fn()} operation={undefined} profile={before} profiles={[before]} template={rendererProviderTemplateSchema.parse(template)}/>);
 expect(probe).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button",{name:"Verify planning capability"}));
 await vi.waitFor(()=>expect(changed).toHaveBeenCalledExactlyOnceWith(after,1));
 expect(probe).toHaveBeenCalledExactlyOnceWith({schema_version:1,profile_id:before.profile_id,model_id:"vendor/future-model",probe_authorization:{max_calls:1,allow_unknown_cost:true}});
 expect(settings).toHaveBeenCalledOnce();
});
