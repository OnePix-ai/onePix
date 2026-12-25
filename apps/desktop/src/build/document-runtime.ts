import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {readFile,mkdir,copyFile,readdir,writeFile,lstat,rm} from "node:fs/promises";
import {dirname,join,relative,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {parse} from "yaml";
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
/** This output is a generated, closed runtime tree, never a user document directory. */
export async function buildDocumentRuntime(output:string,repositoryRoot=resolve(dirname(fileURLToPath(import.meta.url)),"../../../..")){
 const desktop=join(repositoryRoot,"apps/desktop"),require=createRequire(join(desktop,"package.json"));
 const lock=parse(await readFile(join(repositoryRoot,"pnpm-lock.yaml"),"utf8")) as {packages:Record<string,{resolution:{integrity:string}}>};
 const installed:Array<{name:string;version:string;integrity:string}>=[];
 const record=async(name:string,resolver=require)=>{const file=resolver.resolve(`${name}/package.json`),pkg=JSON.parse(await readFile(file,"utf8")) as {name:string;version:string};const integrity=lock.packages[`${pkg.name}@${pkg.version}`]?.resolution.integrity;if(!integrity)throw Error("document_dependency_lock_missing");installed.push({...pkg,name:pkg.name,version:pkg.version,integrity});return dirname(file);};
 const pdf=await record("pdfjs-dist"),mammoth=await record("mammoth"),canvas=await record("@napi-rs/canvas");
 const xml=await record("@xmldom/xmldom",createRequire(join(mammoth,"package.json")));
 if(installed.find(value=>value.name==="pdfjs-dist")?.version!=="6.3.289"||installed.find(value=>value.name==="mammoth")?.version!=="1.13.0"||installed.find(value=>value.name==="@napi-rs/canvas")?.version!=="1.0.9"||installed.find(value=>value.name==="@xmldom/xmldom")?.version!=="0.8.15")throw Error("document_dependency_version_mismatch");
 const target=`${process.platform}-${process.arch}`,nativeName=`@napi-rs/canvas-${target}${process.platform==="win32"?"-msvc":process.platform==="linux"?"-gnu":""}`;
 const nativeRequire=createRequire(join(canvas,"package.json"));await record(nativeName,nativeRequire);if(installed.find(value=>value.name===nativeName)?.version!=="1.0.9")throw Error("document_dependency_version_mismatch");
 await mkdir(output,{recursive:true});if((await readdir(output)).length)throw Error("document_runtime_output_not_empty");
 await copyFile(nativeRequire.resolve(nativeName),join(output,"canvas.node"));
 await build({entryPoints:[join(canvas,"index.js")],outfile:join(output,"canvas.cjs"),platform:"node",format:"cjs",target:"node24",bundle:true,plugins:[{name:"onepix-controlled-canvas-binding",setup(plugin){plugin.onResolve({filter:/^\.\/js-binding$/},()=>({path:"./canvas.node",external:true}));}}]});
 await build({entryPoints:[join(xml,"lib/index.js")],outfile:join(output,"xml.cjs"),platform:"node",format:"cjs",target:"node24",bundle:true});
 await build({stdin:{resolveDir:desktop,sourcefile:"onepix-mammoth-document-entry.cjs",contents:`
const unzip=require("mammoth/lib/unzip"),reader=require("mammoth/lib/docx/docx-reader"),raw=require("mammoth/lib/raw-text").convertElementToRawText;
exports.extractRawText=async({buffer})=>{
 const result=await reader.read(await unzip.openZip({buffer}),{}, {externalFileAccess:false});
 const text=raw(result.value),paragraphs=[];let offset=0;
 const walk=element=>{if(element.type==="paragraph"){const value=raw(element);paragraphs.push({index:paragraphs.length+1,start:offset,end:offset+value.length,text:value});offset+=value.length;}else if(element.children)for(const child of element.children)walk(child);else offset+=raw(element).length;};walk(result.value);
 if(offset!==text.length||paragraphs.length>2048)throw Error("document_paragraph_limit");return {value:text,paragraphs,messages:result.messages};
};`},outfile:join(output,"mammoth.cjs"),platform:"node",format:"cjs",target:"node24",bundle:true});
 await build({entryPoints:[join(repositoryRoot,"packages/node-engine/src/render-host/worker.ts")],outfile:join(output,"style-worker.mjs"),platform:"node",format:"esm",target:"node24",bundle:true,external:["./canvas.cjs"],banner:{js:'import{createRequire as onepixRequire} from "node:module";const require=onepixRequire(import.meta.url);'}});
 await build({entryPoints:[join(desktop,"src/utility/document-worker.ts")],outfile:join(output,"worker.mjs"),platform:"node",format:"esm",target:"node24",bundle:true,external:["./xml.cjs","./mammoth.cjs","./canvas.cjs","./pdf.mjs"]});
 for(const name of ["pdf.mjs","pdf.worker.mjs"])await copyFile(join(pdf,"legacy/build",name),join(output,name));
 const copyTree=async(source:string,destination:string):Promise<void>=>{await mkdir(destination,{recursive:true});for(const entry of await readdir(source,{withFileTypes:true})){if(entry.isSymbolicLink())throw Error("document_asset_symlink");if(entry.isDirectory())await copyTree(join(source,entry.name),join(destination,entry.name));else if(entry.isFile())await copyFile(join(source,entry.name),join(destination,entry.name));else throw Error("document_asset_kind");}};
 for(const name of ["cmaps","standard_fonts","wasm"])await copyTree(join(pdf,name),join(output,name));
 const files:Array<{path:string;sha256:string;bytes:number}>=[];
 const scan=async(directory:string):Promise<void>=>{for(const entry of await readdir(directory,{withFileTypes:true})){const path=join(directory,entry.name);if(entry.isDirectory())await scan(path);else {const bytes=await readFile(path);files.push({path:relative(output,path).replaceAll("\\","/"),sha256:sha(bytes),bytes:bytes.length});}}};await scan(output);
 const manifest={schema_version:1,target,node_major:24,packages:installed.map(({name,version,integrity})=>({name,version,integrity})),files:files.sort((a,b)=>a.path.localeCompare(b.path))};
 await writeFile(join(output,"manifest.json"),JSON.stringify(manifest,null,2)+"\n");return manifest;
}
export function documentRuntimeAssets(repositoryRoot:string,output:string){return {name:"onepix-document-runtime",async closeBundle(){const stat=await lstat(output).catch(()=>undefined);if(stat?.isSymbolicLink())throw Error("document_runtime_output_symlink");await rm(output,{recursive:true,force:true});await buildDocumentRuntime(output,repositoryRoot);}};}
