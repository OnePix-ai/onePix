import {agentCitationSchema} from "@onepix/agent-contracts";
import {describe,expect,test} from "vitest";
const ref={kind:"knowledge",id:"current-fact",scope:{kind:"global"},revision:1,digest:"a".repeat(64)} as const;
const metadata={source_digest:"b".repeat(64),origin:{kind:"authored",description:"Original archived source"},usage:{state:"unknown"},interpretation:"source_material",evidence:{authority:{level:"unassessed",rationale:""},inference:null,assessments:[],human_reviews:[]},captured_at:"2026-09-30T00:00:00Z",attribution:"Original author"};
const citation={kind:"shared_resource",schema_version:1,display_label:"Current fact",scope:{kind:"user",id:"global"},supplied_text:"Repeated fact. Repeated fact.",metadata,proof:{kind:"indexed_excerpt",resource_ref:ref,section_id:"facts",chunk_id:"current-fact.chunk-0001",chunk_digest:"c".repeat(64),source_digest:metadata.source_digest}};
describe("shared Knowledge citation branches",()=>{
 test("retains indexed excerpt identity and source metadata without fabricating source coordinates",()=>{
  expect(agentCitationSchema.safeParse(citation).success).toBe(true);
  expect(agentCitationSchema.safeParse({...citation,proof:{...citation.proof,offset:0}}).success).toBe(false);
  expect(agentCitationSchema.safeParse({...citation,document_id:"fake-file-document"}).success).toBe(false);
 });
 test("keeps actual raw section byte proof separate from normalized repeated indexed text",()=>{
  const supplied_text="Repeated fact.\nRepeated fact.";
  const page={schema_version:1,ref,source:{kind:"knowledge_section",section_id:"facts"},offset:0,total_bytes:new TextEncoder().encode(supplied_text).length,format:"text",page_digest:"d".repeat(64),completeness:"whole"};
  expect(agentCitationSchema.safeParse({...citation,supplied_text,proof:{kind:"section_page",page}}).success).toBe(true);
  // Structural decoding cannot verify text hashes; the plan validator authenticates retained bytes.
  expect(agentCitationSchema.safeParse({...citation,proof:{kind:"section_page",page:{...page,offset:1}}}).success).toBe(false);
 });
 test("preserves independently identified real file attachment citations",()=>{
  expect(agentCitationSchema.safeParse({document_id:"original",chunk_id:"original.chunk-0001",content_digest:"c".repeat(64),display_label:"Original file",scope:{kind:"user",id:"local"}}).success).toBe(true);
 });
});
