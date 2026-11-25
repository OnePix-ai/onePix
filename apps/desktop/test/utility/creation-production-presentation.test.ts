import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {canonicalCreationValue,shortDramaPipelineInputSchema} from "@onepix/application";
import {defaultStyleBrand,defaultStyleLayout,pipelineRequestSchema,templateBundleRefSchema} from "@onepix/domain";
import {creationFixture} from "../../../../packages/application/test/creation-fixture.js";
import {productionAuthoringFixture} from "../../../../packages/application/test/production-authoring-fixture.js";
import {stylePlanInputFixture} from "../../../../packages/application/test/style-plan-fixture.js";
import {DesktopCreationLiveStage} from "../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js";
const bundle=templateBundleRefSchema.parse({id:"onepix.1080x1920.video-default",version:"1.0.0",digest:"a".repeat(64)});
it.each(["missing_catalog","image_template","changed_digest","disabled_art","asset_disabled_art","shot_disabled_art","neutral_layout","conflicting_neutral_layout","bounded_cost","bounded_parent","valid"] as const)("validates production presentation before retaining a child: %s",async defect=>{
 const document=creationFixture(),input=shortDramaPipelineInputSchema.parse(productionAuthoringFixture()),style=stylePlanInputFixture();
 document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};document.resource_bindings=[{ref:style.root}];
 document.style_selection={schema_version:1,preset:{...style.root,kind:"style"},components:{art:null}};input.template={...bundle};
 const art=style.sources[2]!.body;if(art.schema_version!==2||art.style_type!=="art")throw Error("art fixture");
 if(defect==="image_template")input.template.id="onepix.1080x1920.image-default";
 if(defect==="changed_digest")input.template.digest="b".repeat(64);
 if(defect==="disabled_art"||defect==="shot_disabled_art")input.style={schema_version:1,locked_invariants:[],art:art.spec};
 if(defect==="asset_disabled_art")input.asset_preparation.style={schema_version:1,locked_invariants:[],art:art.spec};
 if(defect==="neutral_layout"||defect==="conflicting_neutral_layout"){
  document.style_selection.components={layout:null};
  input.style={schema_version:1,locked_invariants:[],layout:defect==="neutral_layout"?defaultStyleLayout:{...defaultStyleLayout,media:{...defaultStyleLayout.media,corner_radius_px:22}}};
 }
 if(defect==="shot_disabled_art"){delete document.style_selection.components;document.style_selection.shots=[{shot_id:input.shots[0]!.shot_id,components:{art:null}}];}
 input.work={id:document.id,revision:document.revision,digest:createHash("sha256").update(canonicalCreationValue(document)).digest("hex")};
 const admitted=vi.fn(async()=>{throw Error("admission-boundary");}),stage=new DesktopCreationLiveStage({admissions:{get:admitted}} as never,{} as never,"original",async()=>({authoring_recipes:defect==="missing_catalog"?[]:[{bundle}]} as never));
 const unknown={kind:"unknown_allowed"},bounded={kind:"bounded",max_cost_microunits:1000};
 vi.spyOn(stage,"authorization").mockResolvedValue({original:{},grant:{grant_digest:"b".repeat(64),cost_policy:defect==="bounded_cost"?bounded:unknown,parent_allowance:{cost_policy:defect==="bounded_parent"?bounded:unknown}}} as never);
 const state={document,session:{task_session_id:`task_session_${"a".repeat(26)}`},operations:[]},command={tool:{id:"pipeline.execute",version:"1.0.0"},input:{kind:"short-drama",input}},binding={operation_id:"presentation",action:{timestamp:"2026-11-04T00:00:00Z"}},before=canonicalCreationValue(input);
 if(defect==="valid"||defect==="neutral_layout"||defect==="bounded_cost"||defect==="bounded_parent"){await expect(stage.prepare(command as never,state as never,binding as never)).rejects.toThrow("admission-boundary");expect(admitted).toHaveBeenCalledOnce();}
 else{await expect(stage.prepare(command as never,state as never,binding as never)).rejects.toMatchObject({name:"CreationExecutionInputFailure",validation:{issues:[{code:"custom",path:defect.includes("art")?["input",...(defect==="asset_disabled_art"?["asset_preparation"]:[]),"style","art"]:defect==="conflicting_neutral_layout"?["input","style","layout"]:["input","template"]}]}});expect(admitted).not.toHaveBeenCalled();}
 expect(canonicalCreationValue(input)).toBe(before);
});

it.each(["direct", "interactive"] as const)("retains only compatible style authoring in a fresh %s short-drama command", async mode => {
 const document = creationFixture(), input = shortDramaPipelineInputSchema.parse(productionAuthoringFixture());
 const style = stylePlanInputFixture(), art = style.sources[2]!.body;
 if (art.schema_version !== 2 || art.style_type !== "art") throw Error("art fixture");
 document.continuity = {schema_version: 1, requirements: [], visual_pins: [], voice_pins: []};
 document.resource_bindings = [{ref: style.root}];
 document.style_selection = {schema_version: 1, preset: {...style.root, kind: "style"}, components: {art: null}};
 input.work = {id: document.id, revision: document.revision, digest: createHash("sha256").update(canonicalCreationValue(document)).digest("hex")};
 const compatible = {schema_version: 1 as const, locked_invariants: [], brand: defaultStyleBrand};
 input.style = {...compatible, art: art.spec};
 input.asset_preparation.style = {...compatible, art: art.spec};
 const capability_catalog = [
  {...input.storyboard.selection, capabilities: ["image"]},
  {...input.video.selection, capabilities: ["video"]},
  ...input.characters.flatMap(character => character.voice ? [{
   ...character.voice.selection, capabilities: ["speech"], speech_configuration: {custom_voice_id_allowed: true},
  }] : []),
 ];
 const admitted = vi.fn(async () => { throw Error("admission-boundary"); });
 const stage = new DesktopCreationLiveStage({admissions: {get: admitted}} as never, {} as never, "original", async () => ({
  capability_catalog, authoring_recipes: [{bundle: input.template}],
 }) as never);
 vi.spyOn(stage, "authorization").mockResolvedValue({grant: {cost_policy: {kind: "unknown_allowed"}}} as never);
 const state = {document, session: {task_session_id: `task_session_${"a".repeat(26)}`, execution_policy: {mode}}, operations: []};
 const command = {tool: {id: "pipeline.execute", version: "1.0.0"}, input: {kind: "short-drama", input: JSON.parse(JSON.stringify(input))}};
 const parse = vi.spyOn(pipelineRequestSchema, "parse");
 try {
  await expect(stage.prepare(command as never, state as never, {operation_id: "presentation"} as never)).rejects.toMatchObject({message: "admission-boundary"});
  expect(admitted).toHaveBeenCalledOnce();
  expect(parse.mock.results.at(-1)?.value.input.style).toEqual(compatible);
  expect(parse.mock.results.at(-1)?.value.input.asset_preparation.style).toEqual(compatible);
  expect(input.style.art).toEqual(art.spec);
 } finally {
  parse.mockRestore();
 }
});
