import {expect,it} from "vitest";
import {CreationContextReads} from "../src/creation-context-reads.js";
import type {CreationTurnV2} from "@onepix/agent-contracts";
const observation=(id:string,tool:string,output:unknown)=>({operation_id:id,tool:{id:tool,version:"1.0.0"},status:"succeeded",output}) as CreationTurnV2["observations"][number];
const schema=(id:string,tool:string)=>observation(id,"creation.tools.describe",{descriptor:{tool:{id:tool,version:"1.0.0"},input_schema:{type:"object"}}});
const page=(id:string,first:string)=>observation(id,"resources.author.sources",{items:[{handle:`source_${first.repeat(64)}`}],total_count:20});
it("retains the latest exact contract and each source page once",()=>{
 const reads=new CreationContextReads();reads.accept(schema("schema-old","resources.author.sources"));reads.accept(page("page-zero","a"));reads.accept(schema("author","resources.author"));
 reads.accept(schema("schema-new","resources.author.sources"));reads.accept(page("page-zero-new","a"));reads.accept(page("page-next","b"));
 expect(reads.operations()).toEqual(["author","schema-new","page-zero-new","page-next"]);
 reads.clear();expect(reads.operations()).toEqual([]);
});
it("bounds retained reads and refreshes the order of a repeated contract",()=>{
 const reads=new CreationContextReads();for(let n=0;n<8;n++)reads.accept(schema(`op-${n}`,`test.tool-${n}`));
 reads.accept(schema("latest","test.tool-0"));reads.accept(page("page","a"));
 expect(reads.operations()).toHaveLength(8);expect(reads.operations()).not.toContain("op-1");expect(reads.operations()).toContain("latest");
});
it("retains detached original observations independently of ordinary history eviction",()=>{
 const reads=new CreationContextReads(),original=page("page","a");reads.accept(original);
 (original.output as {items:{handle:string}[]}).items[0]!.handle="changed";
 const output=reads.observations();expect(output[0]!.output).toEqual({items:[{handle:`source_${"a".repeat(64)}`}],total_count:20});
 (output[0]!.output as {items:unknown[]}).items=[];
 expect(reads.observations()[0]!.output).toEqual({items:[{handle:`source_${"a".repeat(64)}`}],total_count:20});
});
it("ignores failed, unrelated and malformed observations",()=>{
 const reads=new CreationContextReads();reads.accept({...schema("failed","resources.author"),status:"failed"});reads.accept(observation("other","workspace.read",{items:[{handle:`source_${"a".repeat(64)}`}]}));
 reads.accept(observation("invalid","creation.tools.describe",{descriptor:{tool:{id:"invalid_tool",version:"bad"},input_schema:{}}}));reads.accept(page("invalid-source","x"));
 expect(reads.operations()).toEqual([]);
});

it("retains separate exact authoring kinds without duplicating a repeated kind",()=>{
 const reads=new CreationContextReads();
 const selected=(id:string,kind:string)=>observation(id,"creation.tools.describe",{descriptor:{tool:{id:"resources.author",version:"1.0.0"},resource_kind:kind,input_schema:{type:"object"}}});
 reads.accept(selected("knowledge","knowledge"));reads.accept(selected("skill-old","skill"));reads.accept(selected("skill-new","skill"));
 expect(reads.operations()).toEqual(["knowledge","skill-new"]);
});
it("retains the latest successful resource metadata prerequisite across later schema reads",()=>{
 const reads=new CreationContextReads(),ref={kind:"knowledge",id:"summary",scope:{kind:"global"},revision:0,digest:"a".repeat(64)};
 const get=(operation:string,state_revision:number)=>observation(operation,"resources.get",{status:"ok",value:{metadata:{ref},state:{ref,state_revision}}});
 reads.accept(get("read-old",1));reads.accept(schema("next-schema","resources.author.sources"));reads.accept(get("read-current",2));
 expect(reads.operations()).toEqual(["next-schema","read-current"]);
 reads.accept({...get("failed",3),status:"failed"});reads.accept(observation("missing","resources.get",{status:"ok",value:null}));reads.accept(observation("invalid","resources.get",{status:"ok",value:{metadata:{ref},state:{ref:{...ref,digest:"b".repeat(64)},state_revision:3}}}));
 expect(reads.operations()).toEqual(["next-schema","read-current"]);expect(reads.observations()[1]!.output).toEqual(get("read-current",2).output);
});
