import {expect,it} from "vitest";
import {entryFiles} from "./e2e/fixtures/product-entry-files.js";
import {entryResearch} from "./e2e/fixtures/product-entry-research.js";
import {creatorBrowserInputs} from "../packages/research/src/index.js";
const sha="a".repeat(64),pageId=`page_${"a".repeat(32)}`;
const tool=(id:string)=>({tool:{id,version:"1.0.0"},description:"Root ID: original_root. Default output directory: tasks/original/"});
it("requests a schema-valid wrong CAS and consumes only an actual conflict before the original correct patch",()=>{
 const f=entryFiles("global",true),env={available_tools:["workspace.write","workspace.patch"].map(tool),evidence:{observations:[] as {tool:{id:string};status:string;output:unknown}[]}};
 expect(f.decide(env)).toMatchObject({input:{operation:"write",expected_sha256:null}});
 const receipt={schema_version:1,operation_id:sha,binding_sha256:sha,status:"committed",sha256:sha,byte_count:55};
 env.evidence.observations.push({tool:{id:"workspace.write"},status:"succeeded",output:receipt});
 expect(f.decide(env)).toMatchObject({input:{operation:"write",expected_sha256:"0".repeat(64)}});
 env.evidence.observations.push({tool:{id:"workspace.write"},status:"succeeded",output:{...receipt,status:"conflict"}});
 expect(f.decide(env)).toMatchObject({input:{operation:"patch",expected_sha256:expect.not.stringMatching(/^0+$/)}});expect(f.observed).toHaveLength(2);
});
it("consumes the refused digest without importing and refreshes the actual page before the normal screenshot/download",()=>{
 const r=entryResearch(true),env={available_tools:["web.search","browser.open","browser.click","browser.download","browser.read","browser.screenshot"].map(tool),evidence:{observations:[] as {tool:{id:string};status:string;output:unknown}[]}};
 const page={schema_version:1,page:{schema_version:1,page_id:pageId,canonical_url:"https://entry-source.onepix.test/entry",content_digest:sha,retrieved_at:"2026-10-05T00:00:00Z",links:[],text:r.fact,title:"Original"},observed:{page_id:pageId,snapshot_epoch:1,viewport_epoch:1},viewport:{width:800,height:600,device_scale_factor:1},elements:[{element_id:"element_1",role:"button",name:"Expand original record",research_action:"expand"},{element_id:"element_2",role:"link",name:"Download",research_action:"navigate",href:"https://entry-source.onepix.test/brand.png"}]};
 r.decide(env);env.evidence.observations.push({tool:{id:"web.search"},status:"succeeded",output:{schema_version:1,fetched_at:"2026-10-05T00:00:00Z",page_digest:sha,provider_id:"tavily",query:"original",results:[{canonical_url:page.page.canonical_url,published_at:null,result_id:`source_${"a".repeat(16)}`,snippet:"original",title:"Original"}]}});r.decide(env);
 env.evidence.observations.push({tool:{id:"browser.open"},status:"succeeded",output:page});r.decide(env);env.evidence.observations.push({tool:{id:"browser.click"},status:"succeeded",output:page});
 const negative=r.decide(env) as {tool:{id:string};input:unknown};expect(negative.tool.id).toBe("browser.download");expect(creatorBrowserInputs["browser.download"].parse(negative.input).expected_sha256).toBe("0".repeat(64));
 env.evidence.observations.push({tool:{id:"browser.download"},status:"failed",output:{reason:"research_operation_failed"}});expect(r.decide(env)).toMatchObject({tool:{id:"browser.read"}});expect(r.imports).toHaveLength(0);
 env.evidence.observations.push({tool:{id:"browser.read"},status:"succeeded",output:{...page,observed:{...page.observed,snapshot_epoch:2}}});expect(r.decide(env)).toMatchObject({tool:{id:"browser.screenshot"},input:{observed:{snapshot_epoch:2}}});expect(r.imports).toHaveLength(0);
});

it("cites the exact URLs from original imported observations in the controlled final reply",async()=>{
 const {readFile}=await import("node:fs/promises"),original=JSON.parse(await readFile("tests/fixtures/product-entry/research03-observations.json","utf8"));
 const research=entryResearch(true),env={available_tools:["web.search","browser.open","browser.click","browser.download","browser.read","browser.screenshot","browser.close"].map(tool),evidence:{observations:[] as {tool:{id:string};status:string;output:unknown}[]}};
 let decision=research.decide(env);
 for(const row of original.observed){expect(decision).toMatchObject({type:"command",tool:{id:row.tool}});env.evidence.observations.push({tool:{id:row.tool},status:row.status,output:row.output});decision=research.decide(env);}
 expect(decision).toMatchObject({type:"reply"});
 for(const imported of original.imports)expect((decision as {assistant_message:string}).assistant_message).toContain(imported.source.source_url);
 expect(research.imports).toEqual(original.imports);
});
