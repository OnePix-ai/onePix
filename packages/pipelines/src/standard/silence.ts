import type {StandardInputV2} from "@onepix/application";
import {splitFixedText} from "./split.js";
/** Authored shots own silent alignment; source text remains visual context. */
export function explicitSilentNarrations(input:StandardInputV2):string[]|undefined{
 if(input.authoring?.narration!==false)return;
 const count=input.authoring.shots?.length??(input.mode==="generate"?input.n_scenes:splitFixedText(input.text,input.split_mode).length);
 return Array.from({length:count},()=>"");
}
