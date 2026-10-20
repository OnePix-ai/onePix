import {afterEach,expect,it,vi} from "vitest";
import {DesktopCreationPhaseFeedback} from "../../src/utility/task-session/creation-phase-feedback.js";
import * as sealed from "../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js";
import * as resources from "../../../../packages/node-engine/src/internal/utility/composition/production-resource-bindings.js";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
afterEach(()=>vi.restoreAllMocks());
it.each(["live","terminal","recovery"] as const)("checks real %s production entry's original resource binding and style choice authority",async mode=>{
 const h=phaseFeedbackFixture(),plan={document:h.state.document,work:{id:h.state.document.id,revision:h.state.document.revision,digest:compositionDigest(h.state.document)}};
 const operation={id:h.parent.operation_id,document_revision:h.parent.document.revision,status:mode==="live"?"running":mode==="recovery"?"failed":"succeeded",outcome:{status:mode==="recovery"?"failed":"succeeded"}},state={...h.state,operations:[operation],production_phase:{...h.state.production_phase,production:plan}};
 vi.spyOn(sealed,"readSealedProductionPlan").mockResolvedValue({owner:h.owner,plan,creation:{state}} as never);
 const style={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)},verifyChoice=vi.fn(async()=>{throw Error("actual_style_choice_refused");});
 const hook=vi.spyOn(resources,"verifyProductionResourceBindings").mockImplementation(async(owner,original,verify,signal)=>{expect(owner).toEqual(h.owner);expect(original).toEqual(h.parent.document);if(!verify)throw Error("missing_real_style_callback");await verify(style,signal);});
 const host=new DesktopCreationPhaseFeedback({phase:{sessions:{get:async()=>state},creationAuthority:{resolveProducerOwner:async()=>({parent:h.parent,run:{status:mode==="live"?"running":mode==="recovery"?"failed":"completed"}})},stylePreparation:{verifyChoice}}} as never),signal=new AbortController().signal;
 await expect(host.verifyProduction(h.parent as never,state as never,mode,signal)).rejects.toThrow("actual_style_choice_refused");
 expect(hook).toHaveBeenCalledTimes(1);expect(verifyChoice).toHaveBeenCalledWith(h.owner.run,h.owner.request,style,signal);
});
it.each([
 {run:"interrupted",operation:"unknown",allowed:true},
 {run:"failed",operation:"unknown",allowed:true},
 {run:"running",operation:"failed",allowed:false},
 {run:"completed",operation:"failed",allowed:false},
 {run:"cancelled",operation:"unknown",allowed:false},
 {run:"failed",operation:"running",allowed:true},
 {run:"interrupted",operation:"dispatched",allowed:true},
 {run:"interrupted",operation:"succeeded",allowed:false},
 {run:"failed",operation:"cancelled",allowed:false},
])("keeps accepted recovery status narrow for $run run / $operation operation",async({run,operation,allowed})=>{
 const h=phaseFeedbackFixture(),plan={document:h.state.document,work:{id:h.state.document.id,revision:h.state.document.revision,digest:compositionDigest(h.state.document)}};
 const state={...h.state,operations:[{id:h.parent.operation_id,document_revision:h.parent.document.revision,status:operation}],production_phase:{...h.state.production_phase,production:plan}};
 vi.spyOn(sealed,"readSealedProductionPlan").mockResolvedValue({owner:h.owner,plan,creation:{state}} as never);
 const hook=vi.spyOn(resources,"verifyProductionResourceBindings").mockImplementation(async()=>{throw Error("original_resources_rechecked");});
 const producer=vi.fn(async()=>({parent:h.parent,run:{status:run}}));
 const host=new DesktopCreationPhaseFeedback({phase:{sessions:{get:async()=>state},creationAuthority:{resolveProducerOwner:producer}}} as never),signal=new AbortController().signal;
 await expect(host.verifyProduction(h.parent as never,state as never,"recovery",signal)).rejects.toThrow(allowed?"original_resources_rechecked":"production_phase_original_status_mismatch");
 expect(hook).toHaveBeenCalledTimes(allowed?1:0);
 expect(producer).toHaveBeenCalledWith(h.parent.operation_id,signal,false);
});
