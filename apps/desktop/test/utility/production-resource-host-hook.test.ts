import {afterEach,expect,it,vi} from "vitest";
import {DesktopCreationPhaseFeedback} from "../../src/utility/task-session/creation-phase-feedback.js";
import * as sealed from "../../../../packages/node-engine/src/internal/utility/composition/production-plan-owner.js";
import * as resources from "../../../../packages/node-engine/src/internal/utility/composition/production-resource-bindings.js";
import {phaseFeedbackFixture} from "./phase-feedback-fixture.js";
import {compositionDigest} from "../../src/utility/media/creation-composition-authority.js";
afterEach(()=>vi.restoreAllMocks());
it.each(["live","terminal"] as const)("checks real %s production entry's original resource binding and style choice authority",async mode=>{
 const h=phaseFeedbackFixture(),plan={document:h.state.document,work:{id:h.state.document.id,revision:h.state.document.revision,digest:compositionDigest(h.state.document)}};
 const operation={id:h.parent.operation_id,document_revision:h.parent.document.revision,status:mode==="live"?"running":"succeeded",outcome:{status:"succeeded"}},state={...h.state,operations:[operation],production_phase:{...h.state.production_phase,production:plan}};
 vi.spyOn(sealed,"readSealedProductionPlan").mockResolvedValue({owner:h.owner,plan,creation:{state}} as never);
 const style={kind:"style" as const,id:"onepix-neutral",scope:{kind:"global" as const},revision:1,digest:"a".repeat(64)},verifyChoice=vi.fn(async()=>{throw Error("actual_style_choice_refused");});
 const hook=vi.spyOn(resources,"verifyProductionResourceBindings").mockImplementation(async(owner,original,verify,signal)=>{expect(owner).toEqual(h.owner);expect(original).toEqual(h.parent.document);if(!verify)throw Error("missing_real_style_callback");await verify(style,signal);});
 const host=new DesktopCreationPhaseFeedback({phase:{sessions:{get:async()=>state},creationAuthority:{resolveProducerOwner:async()=>({parent:h.parent,run:{status:mode==="live"?"running":"completed"}})},stylePreparation:{verifyChoice}}} as never),signal=new AbortController().signal;
 await expect(host.verifyProduction(h.parent as never,state as never,mode,signal)).rejects.toThrow("actual_style_choice_refused");
 expect(hook).toHaveBeenCalledTimes(1);expect(verifyChoice).toHaveBeenCalledWith(h.owner.run,h.owner.request,style,signal);
});
