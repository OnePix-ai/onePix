import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {browserObservationSchema,webSearchResultPageSchema,type BrowserObservationV1} from "../../../packages/research/src/index.js";
import {creationResearchImportSchema,type CreationResearchImportV1} from "@onepix/agent-contracts";

const host="https://entry-source.onepix.test",fact="The library opened in 1998. The original record is available for verification.";
const html=`<!doctype html><html><head><title>Original library record</title><meta charset="utf-8"></head><body><h1>Library source archive</h1><button aria-expanded="false" aria-controls="record" onclick="document.getElementById('record').hidden=false;this.setAttribute('aria-expanded','true')">Expand original record</button><section id="record" hidden><p>${fact}</p><a href="${host}/brand.png">Download original brand image</a></section></body></html>`;
type Envelope={available_tools:{tool:{id:string;version:string}}[];evidence:{observations:{tool:{id:string};status:string;output:unknown}[]}};
/** Test provider decisions use only returned search results, actual DOM identities and original imports. */
export function entryResearch(negativeDigest=false){
 const png=readFileSync("resources/brand/onepix-icon-1024.png"),sha256=createHash("sha256").update(png).digest("hex");
 const observed:unknown[]=[],imports:CreationResearchImportV1[]=[],requests:Record<string,string|number>[]=[];
 let attemptedNegative=false,refresh=false,pendingNegative=false,pendingRefresh=false;
 let step=0,pending:string|undefined,page:BrowserObservationV1|undefined,url:string|undefined;
 const record=(id:string,input:unknown)=>{pending=id;return {schema_version:1,type:"command",tool:{id,version:"1.0.0"},input,assistant_message:`Read original research evidence: step ${step+1}`};};
 return {fact,sha256,bytes:png.length,observed,imports,requests,get acceptsFailure(){return pendingNegative;},
 serve(path:string|undefined,method:string|undefined,body:Buffer){
  if(path?.startsWith("/v1/"))return undefined;
  let content:Buffer,type:string;
  if(path==="/search"&&method==="POST"){
   const parsed=JSON.parse(body.toString()) as {query?:string};if(parsed.query!=="onePix original library opening record")throw Error("original_search_query_required");
   type="application/json";content=Buffer.from(JSON.stringify({results:[{title:"Original library record",url:`${host}/entry`,content:"Expand the original dated library record and inspect the source image.",published_date:null}]}));
  }else if(path==="/entry"&&method==="GET"){type="text/html; charset=utf-8";content=Buffer.from(html);}
  else if(path==="/brand.png"&&method==="GET"){type="image/png";content=png;}
  else throw Error("controlled_research_route_denied");
  requests.push({path:path!,method:method!,request_bytes:body.length,response_bytes:content.length,response_sha256:createHash("sha256").update(content).digest("hex")});
  return {body:content,type};
 },decide(envelope:Envelope):unknown{
  if(pending){
   const last=envelope.evidence.observations.at(-1);if(!last||last.tool.id!==pending||(!pendingNegative&&last.status!=="succeeded"))throw Error("original_research_observation_required");
   observed.push({step,tool:pending,status:last.status,negative_digest:pendingNegative,output:last.output});
   if(pendingNegative){if(last.status!=="failed"||JSON.stringify(last.output)!==JSON.stringify({reason:"research_operation_failed"}))throw Error("actual_digest_refusal_required");pendingNegative=false;refresh=true;}
   else {
   if(pending==="web.search"){
    const search=webSearchResultPageSchema.parse(last.output);url=search.results.find(result=>result.canonical_url===`${host}/entry`)?.canonical_url;if(!url)throw Error("original_search_result_required");
   }else if(pending==="browser.screenshot"||pending==="browser.download"){
    if(typeof last.output!=="object"||last.output===null||!("imported" in last.output)||!("observation" in last.output))throw Error("original_research_import_required");
    const imported=creationResearchImportSchema.parse(last.output.imported);if(imported.source.kind!==(pending==="browser.screenshot"?"screenshot":"download")||!imported.media||!imported.byte_count)throw Error("original_import_media_required");
    if(pending==="browser.download"&&(imported.byte_count!==png.length||imported.source.content_digest!==sha256))throw Error("original_download_bytes_changed");
    imports.push(imported);page=browserObservationSchema.parse(last.output.observation);
   }else if(pending!=="browser.close")page=browserObservationSchema.parse(last.output);
   if(pending==="browser.click"&&!page!.page.text.includes(fact))throw Error("actual_dynamic_source_fact_missing");
   if(!pendingRefresh)step++;else {pendingRefresh=false;refresh=false;}
   }pending=undefined;
  }
  const command=(()=>{
   if(step===0)return record("web.search",{schema_version:1,query:"onePix original library opening record",max_results:1,safe_search:"strict"});
   if(step===1)return record("browser.open",{schema_version:1,url});
   if(!page)throw Error("actual_observed_page_required");
   if(step===2){const element=page.elements.find(item=>item.name==="Expand original record"&&item.research_action==="expand");if(!element)throw Error("actual_expand_control_required");return record("browser.click",{schema_version:1,observed:page.observed,target:{kind:"element",element_id:element.element_id}});}
   if(step===3&&negativeDigest&&!attemptedNegative){const element=page.elements.find(item=>item.href===`${host}/brand.png`);if(!element)throw Error("actual_download_link_required");attemptedNegative=true;pendingNegative=true;return record("browser.download",{schema_version:1,observed:page.observed,element_id:element.element_id,expected_sha256:"0".repeat(64)});}
   if(refresh){pendingRefresh=true;return record("browser.read",{schema_version:1,observed:page.observed});}
   if(step===3)return record("browser.screenshot",{schema_version:1,observed:page.observed});
   if(step===4){const element=page.elements.find(item=>item.href===`${host}/brand.png`);if(!element)throw Error("actual_download_link_required");return record("browser.download",{schema_version:1,observed:page.observed,element_id:element.element_id,expected_sha256:sha256});}
   if(step===5)return record("browser.close",{schema_version:1,observed:page.observed});
   return undefined;
  })();
  if(command){if(!envelope.available_tools.some(row=>row.tool.id===command.tool.id))throw Error("original_research_tool_not_offered");return command;}
  if(imports.length!==2)throw Error("original_research_imports_missing");
  return {schema_version:1,type:"reply",assistant_message:`Research complete. I observed the expanded original page: ${fact} I retained the actual screenshot and downloaded source bytes. Source rights remain unknown. The current work and review are unchanged. Sources: ${imports.map(imported=>imported.source.source_url).join(" ; ")}.`,rolling_summary:`Original dynamic source: ${host}/entry; ${fact} Two owned import receipts preserve source provenance.`};
 }};
}
