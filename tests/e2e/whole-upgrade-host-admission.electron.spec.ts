import { requireVideoCreationDocument } from "@onepix/domain";
import {test,expect} from "@playwright/test";
import {randomUUID,createHash} from "node:crypto";
import {mkdir,readFile,writeFile,stat} from "node:fs/promises";
import {join} from "node:path";
import {PNG} from "pngjs";
import {canonicalCreationValue,compositionAdmissionSchema} from "@onepix/application";
import {FsArtifactStore,FsCheckpointStore,FsTaskStore} from "@onepix/persistence";
import {creationCompositionContextSchema} from "@onepix/pipelines/creation-composition";
import {listenWholeUpgradeMixedModel} from "./fixtures/whole-upgrade-mixed-model.js";
import {launchWholeUpgradeEntry} from "./support/whole-upgrade-entry.js";
import {readJsonl} from "./fixtures/product-entry-jsonl.cjs";

const sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
type Observation={stage:string;status:string;task_id?:string;intentional_test_stop?:true;errno?:string;guard?:string;frames?:string[]};
const observations=async(path:string):Promise<Observation[]>=>{
 try{return (await readFile(path,"utf8")).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line) as Observation);}
 catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return [];throw error;}
};

test("fresh current-form Main and Utility admit actual three-source setup before an explicit test stop",async({},info)=>{
 test.skip(process.env.ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC!=="1"||process.env.ONEPIX_PRODUCT_ENTRY_ADMIT_ONLY!=="1","Explicit admission observation only; ordinary mixed-video coverage remains independent.");
 test.setTimeout(570000);
 const owned=info.outputPath(`fresh-host-admission-${randomUUID()}`),project=join(owned,"source-project");await mkdir(project,{recursive:true});
 const image=new PNG({width:4,height:4});for(let i=0;i<image.data.length;i+=4){image.data[i]=30;image.data[i+1]=80;image.data[i+2]=140;image.data[i+3]=255;}
 const wave=Buffer.alloc(44+22050*2);wave.write("RIFF",0);wave.writeUInt32LE(wave.length-8,4);wave.write("WAVEfmt ",8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(22050,24);wave.writeUInt32LE(44100,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write("data",36);wave.writeUInt32LE(wave.length-44,40);
 const inputs={"brief.txt":Buffer.from("Original fresh project source facts. Preserve the exact brand image, motion video and source audio. This diagnostic stops after admitted setup before materialization.\n"),"brand.png":PNG.sync.write(image),"motion.mp4":await readFile("tests/fixtures/media/provider-verification-rc-output.mp4"),"voice.wav":wave};
 for(const [name,bytes]of Object.entries(inputs))await writeFile(join(project,name),bytes);
 const sourceFacts=async()=>Promise.all(Object.entries(inputs).map(async([path])=>{const bytes=await readFile(join(project,path));return {path,bytes:bytes.length,sha256:sha(bytes),mode:(await stat(join(project,path))).mode&0o777};}));
 const before=await sourceFacts();await writeFile(join(owned,"source-before.json"),JSON.stringify(before,null,2));
 const model=await listenWholeUpgradeMixedModel(join(owned,"model.jsonl"),inputs,undefined,{admissionOnly:true});let entry:Awaited<ReturnType<typeof launchWholeUpgradeEntry>>|undefined;
 try{
  entry=await launchWholeUpgradeEntry(owned,model.origin,project);const {page}=entry;
  await page.getByRole("button",{name:"Create folder project",exact:true}).click();await page.getByLabel("Project name",{exact:true}).fill("Fresh admitted setup");await page.getByRole("button",{name:"Create and open",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Create folder project",exact:true});
  await expect.poll(async()=>{if(await dialog.getByRole("alert").isVisible())throw Error(`Current project creation failed: ${await dialog.getByRole("alert").textContent()}`);return dialog.isVisible();},{timeout:300000}).toBe(false);
  const projects=await page.evaluate(()=>window.onePix.project.list());expect(projects).toHaveLength(1);const registered=projects[0]!;model.setRoot(`root_${registered.project_id}`);
  const id=await entry.create("Read the whole brief.txt, import and adopt the exact brand.png, motion.mp4 and voice.wav from this project, then dispatch the three-frame source composition directly with zero review. This explicitly authorized test stops after admitted setup; do not generate media or call a paid provider.","direct",false);
  const diagnosticPath=join(entry.profile,"home/.onepix/runtime-v1/cache/product-entry-assembly-diagnostic.jsonl");let detail:Awaited<ReturnType<typeof entry.detail>>|undefined;
  await Promise.race([expect.poll(async()=>{
   const rows=await observations(diagnosticPath),firstFailure=rows.find(row=>row.stage==="composition.admit"&&row.status==="failed");
   if(firstFailure)throw Error(`Actual composition admit rejected: ${JSON.stringify(firstFailure)}`);
   const current=await entry!.detail(id),selected=current.runs.find(run=>run.selected);
   if(rows.some(row=>row.stage==="composition.reconcile"&&row.intentional_test_stop===true)&&selected?.status==="failed"){detail=current;return true;}
   if(selected?.status==="failed")throw Error(`Actual operation failed before intentional stop: ${JSON.stringify(selected)}`);
   return false;
  },{timeout:420000,intervals:[1000,3000]}).toBe(true),model.failure.then(error=>{throw error;})]);
  const selected=detail!.runs.find(run=>run.selected)!;expect(detail!.project_id).toBe(registered.project_id);expect(model.imports.size).toBe(3);expect(model.adopted.size).toBe(3);expect(requireVideoCreationDocument(detail!.creation_document!)?.shots).toHaveLength(3);expect(requireVideoCreationDocument(detail!.creation_document!).brief.output.duration_frames).toBe(3);
  const rows=await observations(diagnosticPath);expect(rows).toContainEqual(expect.objectContaining({task_id:selected.task_id,stage:"composition.admit",status:"started"}));expect(rows).toContainEqual(expect.objectContaining({task_id:selected.task_id,stage:"composition.admit",status:"completed"}));expect(rows).toContainEqual(expect.objectContaining({task_id:selected.task_id,stage:"composition.reconcile",status:"failed",intentional_test_stop:true}));expect(rows.filter(row=>row.stage==="composition.admit"&&row.status==="failed")).toHaveLength(0);
  const tasksRoot=join(entry.profile,"home/.onepix/runtime-v1/data/tasks"),checkpoint=await new FsCheckpointStore(tasksRoot).load(selected.task_id),actualRun=await new FsTaskStore(tasksRoot).loadRun(selected.task_id);expect(checkpoint).toMatchObject({completed_stage:"setup_environment",next_stage:"post_production"});
  const context=creationCompositionContextSchema.parse(checkpoint!.context);expect(context.admitted).toBe(true);expect(actualRun?.status).toBe("failed");
  if(context.input.intent.owner.kind!=="creation")throw Error("Actual creation child owner required");
  const childId=context.input.intent.owner.admission_id,key=JSON.stringify(["admission",childId,null]),childPath=join(entry.profile,"home/.onepix/runtime-v1/data/agent/creation-compositions-v1",`r${sha(Buffer.from(key)).slice(0,58)}.json`),childBytes=await readFile(childPath),envelope=JSON.parse(childBytes.toString()),child=compositionAdmissionSchema.parse(envelope.record.value);
  expect(envelope.digest).toBe(sha(Buffer.from(canonicalCreationValue(envelope.record))));expect(envelope.record.digest).toBe(sha(Buffer.from(canonicalCreationValue(child))));expect(envelope.record.id).toBe(key);expect(child.task_id).toBe(selected.task_id);expect(child.task_session_id).toBe(id);expect(child.sources).toHaveLength(3);expect(child.sources.map(pin=>pin.source.kind).sort()).toEqual(["audio","image","video"]);
  for(const ref of model.adopted.values())expect(child.sources.some(pin=>canonicalCreationValue(pin.source)===canonicalCreationValue(ref))).toBe(true);
  expect(child.styles.some(pin=>pin.ref.id==="onepix-neutral")).toBe(true);expect(await new FsArtifactStore(tasksRoot,{now:()=>new Date()}).list(selected.task_id)).toHaveLength(0);
  const ipc=readJsonl(entry.ipc).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));expect(ipc.filter(row=>row.event==="request"&&/approve|confirm-review|generate-plan/u.test(row.channel))).toHaveLength(0);
  const after=await sourceFacts();expect(after).toEqual(before);
  await writeFile(join(owned,"proof.json"),JSON.stringify({id,registered,detail,actualRun,checkpoint,child:{path:childPath,bytes:childBytes.length,sha256:sha(childBytes),value:child},observations:rows,source_before:before,source_after:after,imports:[...model.imports],adopted:[...model.adopted],scope:"Fresh genuine current-form Main/Utility and native setup admission. Intentional explicit test stop before reconciliation/materialization; no completed film/workflow, no original03 authority/clock/profile replication. Ordinary startup and neutral preparation are real effects."},null,2));
 }finally{try{if(entry){try{await writeFile(join(owned,"closed-boundary.json"),JSON.stringify({observations:await observations(join(entry.profile,"home/.onepix/runtime-v1/cache/product-entry-assembly-diagnostic.jsonl")),source_after:await sourceFacts()},null,2));}finally{await entry.close();}}}finally{await model.close();}}
});
