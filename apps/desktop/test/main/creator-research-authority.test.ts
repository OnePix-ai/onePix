import { productEntryNativeFixture } from "../../../../tests/support/product-entry-native-fixture.js";
import {fakePage} from "./creator-web-fetch-fixture.js";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { creatorResearchRequestSchema } from "@onepix/contracts";
import { prepareOnePixUserDataLayout } from "../../src/main/onepix-user-data-bootstrap.js";
import { openDesktopCredentials } from "../../src/main/local-credential-storage.js";
import { SearchConnectorSettingsService } from "../../src/main/search-connector-settings-service.js";
import { createAtomicFileAdapter } from "../../src/main/atomic-file-adapter.js";
import { openDesktopCliSearch } from "../../src/main/agent-cli-search.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { videoCreationDocumentSchema, taskSessionSchema, type CreationResearchAuthorizationV1 } from "@onepix/domain";
import { creationJournalEventSchema } from "@onepix/agent-contracts";
import { FileTaskSessionStore, FileCreationModelPinStore } from "@onepix/persistence";
import { recordFileName } from "../../../../packages/persistence/src/agent-record-file.js";
import { DesktopCreationEntry } from "../../src/utility/task-session/creation-entry.js";
import { creationModelFixture } from "../utility/creation-model-fixture.js";
import { creationModelIdentitySchema } from "../../src/creation-model-identity.js";
import { catalogFixture } from "../../../../packages/agent-contracts/test/creation-catalog-fixture.js";
const roots:string[]=[];afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const authorization={schema_version:1 as const,allowed_actions:["browser.open" as const,"browser.download" as const,"browser.screenshot" as const],connectors:[],network_policy:"public_only" as const,budget:{max_operations:32,max_network_requests:128,max_bytes:16777216,max_time_ms:300000,cost_policy:{kind:"bounded" as const,max_cost_microunits:0}}};
const searchAuthorization: CreationResearchAuthorizationV1 = {
 ...authorization, allowed_actions: ["web.search"], connectors: ["tavily"],
 budget: { ...authorization.budget, cost_policy: { kind: "unknown_allowed" } },
};
const searchInput = { schema_version: 1, query: "Public source", max_results: 2, safe_search: "strict" };
const searchPin = { connector_id: "tavily" as const, credential_version: "00000000-0000-4000-8000-000000000001", adapter_version: "1.0.0" as const };
async function fixture(authorized=true,tool="browser.open",requestedInput:unknown={url:"https://example.com/"},scope:{root?:string;id?:string;text?:string}={}){
 const root=scope.root??await realpath(await mkdtemp(join(tmpdir(),"main-research-authority-")));if(!scope.root)roots.push(root);const clock={now:()=>new Date("2026-09-27T00:00:00Z")},id=scope.id??`task_session_${"d".repeat(26)}`;
 const metadata=new FileTaskSessionStore(root);
 const entry=new DesktopCreationEntry({root,clock,metadata,workspaces:{load:async()=>undefined},tasks:{loadRun:async()=>undefined,loadMetadata:async()=>undefined},artifacts:{list:async()=>[],get:async()=>undefined},kernel:{cancel:async()=>{},startWithAcceptance(){throw Error("unexpected paid call");}},snapshots:{retainForTasks:async()=>{throw Error("unexpected provider pin");}}});
 const document=videoCreationDocumentSchema.parse({schema_version:2, work_kind: "video",id:"research-work",revision:0,brief:{title:"Research",objective:"Research",language:"zh-CN",output:{schema_version:1,width:64,height:64,fps:{numerator:30,denominator:1},duration_frames:1,duration_tolerance_frames:0}},shots:[],artifacts:[],timeline:{clips:[]},audio_tracks:[],resource_bindings:[]});
 const research:CreationResearchAuthorizationV1=tool==="web.search"?searchAuthorization:tool==="web.fetch"?{...authorization,allowed_actions:["web.fetch"]}:authorization;
 await entry.controller.create({operation_id:"original-research",task_session_id:id,kind:"agent",display_title:"Research",output_policy:"global",scope:"global",document,execution_policy:{schema_version:1,mode:"interactive"},resource_catalog_revision:0,resources:[],models:[],budget:{max_calls:1,max_cost_microunits:0},...(authorized?{research_authorization:research}:{})});
 await metadata.save(taskSessionSchema.parse({schema_version:1,task_session_id:id,kind:"agent",phase:"draft",revision:0,created_at:clock.now().toISOString(),updated_at:clock.now().toISOString(),display_title:"Research",output_policy:"global",agent_session_ids:[],run_task_ids:[]}),null);
 await entry.controller.send({task_session_id:id,event_id:"user",text:scope.text??"Research the public web"});
 const owner=(await entry.initializations.get(id))!;
 const model=creationModelFixture({capabilities:{structured_json:true,native_tool_calls:false,vision:false},fitsContext:()=>true,decide:async()=>{throw Error("not called");}});
 const lease=(await model.runtime.beginCreation())!;
 await new FileCreationModelPinStore({root,modelSchema:creationModelIdentitySchema}).save({schema_version:1,task_session_id:id,continuation_id:"research-run",original_owner_digest:owner.identity_digest,created_at:clock.now().toISOString(),model:lease.identity});lease.release();
 const command={id:tool,version:"1.0.0"},input=requestedInput;
 const append=async(event_id:string,payload:unknown)=>{const head=await entry.journal.readHead(id);await entry.journal.append(creationJournalEventSchema.parse({schema_version:2,task_session_id:id,event_id,sequence:head?.event_count??0,timestamp:clock.now().toISOString(),document_revision:0,stage:"brief",payload}),head?.revision??null);};
 await append("start",{type:"continuation.start",continuation_id:"research-run",model_call_limit:2,tool_call_limit:2});
 await append("request",{type:"model.request",continuation_id:"research-run",resource_catalog:catalogFixture(0),applied_resources:[],resource_context_issues:[]});
 await append("decision",{type:"model.decision",continuation_id:"research-run",request_event_id:"request",decision:{schema_version:2,type:"command",assistant_message:"Read",tool:command,input}});
 await append("action",{type:"action.intent",continuation_id:"research-run",decision_event_id:"decision",operation_id:"research-action"});
 const request={schema_version:1,task_session_id:id,action_event_id:"action",command,input};
 return {root,entry,id,append,request};
}

async function searchHome() {
 const home = await realpath(await mkdtemp(join(tmpdir(), "onepix-search-home-")));
 roots.push(home);
 const layout = await prepareOnePixUserDataLayout(home);
 const paths = [layout.root, layout.configRoot, layout.agentRoot, layout.backupsRoot] as const;
 const credentials = await openDesktopCredentials(layout.configRoot, () => { throw Error("No migration"); });
 const settings = new SearchConnectorSettingsService({
  credentials: credentials.search, settingsFile: createAtomicFileAdapter(layout.configRoot, "search-connectors.json"),
 });
 const snapshot = () => Promise.all([layout.searchConnectorsFile, layout.searchCredentialsFile].map(async path => ({
  contents: await readFile(path), ino: (await stat(path)).ino,
 })));
 return { home, layout, paths, credentials, settings, snapshot };
}

it("desktop CLI and UI share one anonymous, metered fetch receipt without search credentials", async () => {
 const { home, layout, paths } = await searchHome();
 const input = {schema_version:1, url:"https://example.org/article?q=onePix"};
 const { request } = await fixture(true, "web.fetch", input, {root:layout.agentRoot});
 const command = creatorResearchRequestSchema.parse(request);
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");
 const {FileCreationResearchStore}=await import("@onepix/persistence");
 const authority = new CreatorResearchAuthority(layout.agentRoot,layout.configRoot);
 const clock = { now: () => new Date() };
 const store = new FileCreationResearchStore(layout.agentRoot,clock);
 const denied = async () => {throw Error("no browser or connector");};
 const desktop = new CreatorResearchHost({authority,clock,store,search:{pinConnectors:denied,searchPinned:denied},browser:{perform:denied}});
 const signal = new AbortController().signal;
 const cli = (await openDesktopCliSearch(home, ...paths))!;
 const preferences = createAtomicFileAdapter(layout.configRoot, "settings.json");
 const setScope = async (scope:string) => preferences.writeAtomic(new TextEncoder().encode(JSON.stringify({research:{scope}})));
 const {resolver,send} = fakePage(200,{"content-type":"application/json"},'{"id":1}');
 try {
   await setScope("search");
   expect(await cli.fetchAvailable()).toBe(false);
   await expect(cli.creator(command,"dispatch",signal)).rejects.toThrow("research_action_not_authorized");
   expect(send).not.toHaveBeenCalled();
   await setScope("browser");
   expect(await cli.fetchAvailable()).toBe(true);
   expect(await cli.available()).toBe(false);
   const result=await cli.creator(command,"dispatch",signal);
   expect(result).toMatchObject({status:"succeeded",output:{url:input.url,statusCode:200,body:{kind:"text",content:'{"id":1}'},truncated:false}});
   expect(resolver).toHaveBeenCalledOnce();
   expect(send.mock.calls[0]![0]).toMatchObject({hostname:"93.184.216.34",servername:"example.org",agent:false,headers:{host:"example.org"},path:"/article?q=onePix",rejectUnauthorized:true});
   const {grant_id}=await authority.resolve(command,"lookup");
   expect(await store.get(grant_id)).toMatchObject({usage:{network_requests:1,operations:1,bytes:8,unknown_cost_operations:0}});
   expect(await desktop.execute(command,signal)).toEqual(result);
   await setScope("off");
   expect(await desktop.lookup(command)).toEqual(result);
   expect(await cli.creator(command,"lookup",signal)).toEqual(result);
   expect(send).toHaveBeenCalledOnce();
 } finally {resolver.mockRestore();send.mockRestore();}
});

it("desktop CLI search revalidates original actions, uses pinned credentials read-only and reopens receipts offline", async () => {
 const { home, layout, paths, settings, snapshot } = await searchHome();
 await settings.setCredential("tavily", "only-the-connector-sees-this");
 await settings.setEnabled("tavily", true);
 const before = await snapshot();
 const { request } = await fixture(true, "web.search", searchInput, { root: layout.agentRoot });
 const command = creatorResearchRequestSchema.parse(request);
 const signal = new AbortController().signal;
 const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
  results: [{ title: "Source", url: "https://example.org/source", content: "Public evidence" }],
 }));
 try {
  const cli = (await openDesktopCliSearch(home, ...paths))!;
  expect(await cli.available()).toBe(true);
  expect(await cli.creator(command, "lookup", signal)).toBeNull();
  const preferences = createAtomicFileAdapter(layout.configRoot, "settings.json");
  const setScope = async (scope:string) => preferences.writeAtomic(new TextEncoder().encode(JSON.stringify({research:{scope}})));
  await setScope("off");
  expect(await cli.available()).toBe(false);
  await expect(cli.creator(command, "dispatch", signal)).rejects.toThrow("research_action_not_authorized");
  await setScope("search");
  await expect(cli.creator({ ...command, input: { ...searchInput, query: "Substituted" } }, "dispatch", signal)).rejects.toThrow();
  await expect(cli.creator({ ...command, command: { ...command.command, id: "browser.open" } }, "dispatch", signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  const result = await cli.creator(command, "dispatch", signal);
  expect(result).toMatchObject({ status: "succeeded", output: { provider_id: "tavily" } });
  expect(JSON.stringify(result)).not.toContain("only-the-connector-sees-this");
  expect(fetch.mock.calls[0]![0]).toBe("https://api.tavily.com/search");
  expect(await snapshot()).toEqual(before);
  await settings.setEnabled("tavily", false);
  const reopened = (await openDesktopCliSearch(home, ...paths))!;
  expect(await reopened.available()).toBe(false);
  expect(await reopened.creator(command, "lookup", signal)).toEqual(result);
  expect(await reopened.creator(command, "dispatch", signal)).toEqual(result);
  await setScope("off");
  expect(await reopened.creator(command, "lookup", signal)).toEqual(result);
  expect(fetch).toHaveBeenCalledOnce();
 } finally { fetch.mockRestore(); }
});

it("desktop CLI search does not accept alternate roots, missing authorization or unversioned search keys", async () => {
 const { home, layout, paths, credentials, settings, snapshot } = await searchHome();
 for (let i = 0; i < paths.length; i++) {
  const altered: [string, string, string, string] = [...paths];
  altered[i] = home;
  expect(await openDesktopCliSearch(home, ...altered)).toBeUndefined();
 }
 await settings.setCredential("tavily", "example-key");
 await settings.setEnabled("tavily", true);
 const cli = (await openDesktopCliSearch(home, ...paths))!;
 const { request } = await fixture(false, "web.search", searchInput, { root: layout.agentRoot });
 const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("unexpected fetch"));
 try {
  await expect(cli.creator(creatorResearchRequestSchema.parse(request), "dispatch", new AbortController().signal)).rejects.toThrow();
  await credentials.search.save(JSON.stringify({ tavily: "legacy-unversioned" }));
  const before = await snapshot();
  expect(await cli.available()).toBe(false);
  const fresh = await fixture(true, "web.search", searchInput, { root: layout.agentRoot, id: `task_session_${"z".repeat(26)}` });
  await expect(cli.creator(creatorResearchRequestSchema.parse(fresh.request), "dispatch", new AbortController().signal)).rejects.toThrow();
  expect(await snapshot()).toEqual(before);
  expect(fetch).not.toHaveBeenCalled();
 } finally { fetch.mockRestore(); }
});
it("Main derives research authority from original files and rejects substituted commands and new user boundaries",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");const authority=new CreatorResearchAuthority(f.root);
 const original=await authority.resolve(f.request,"dispatch");expect(original.authorization).toEqual(authorization);expect(original.owner.kind).toBe("initialization");expect(original.work_id).toBe("research-work");
 await expect(authority.resolve({...f.request,input:{url:"https://other.example/"}},"dispatch")).rejects.toThrow("research_command_mismatch");
 await f.append("new-user",{type:"user.message",text:"Changed instructions"});
 await expect(authority.resolve(f.request,"dispatch")).rejects.toThrow("research_original_intent_changed");
 expect((await authority.resolve(f.request,"lookup")).operation_id).toBe(original.operation_id);
});
it("Main never grants research to historical tasks with only browser availability",async()=>{
 const f=await fixture(false);const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 await expect(new CreatorResearchAuthority(f.root).resolve(f.request,"dispatch")).rejects.toThrow("research_authorization_required");
});

it.each([
 { status: 401, body: { message: "private provider response" }, code: "invalid_credential" },
 { status: 200, body: { results: [{ url: "http://example.org", title: "Source", content: "Evidence" }] }, code: "unsafe_url" },
])("settles the original web search after a known $code response", async ({ status, body, code }) => {
 const f = await fixture(true, "web.search", searchInput);
 const { CreatorResearchAuthority } = await import("../../src/main/creator-research-authority.js");
 const { CreatorResearchHost } = await import("../../src/main/creator-research-host.js");
 const { ExternalSearchService } = await import("../../src/main/external-search-service.js");
 const { ExternalSearchFetchTransport } = await import("../../src/main/external-search-fetch-transport.js");
 const { FileCreationResearchStore } = await import("@onepix/persistence");
 let now = Date.parse("2026-09-27T00:00:00Z");
 const clock = { now: () => new Date(now) }, store = new FileCreationResearchStore(f.root, clock);
 const authority = new CreatorResearchAuthority(f.root);
 const fetchResponse = vi.fn(async () => {
  now += 5000;
  return Response.json(body, { status });
 });
 const search = new ExternalSearchService({
  clock, transport: new ExternalSearchFetchTransport(fetchResponse),
  settings: {
   get: async () => { throw Error("must use pinned settings"); },
   resolveCredential: async () => { throw Error("must use pinned credentials"); },
   pinConnector: async () => searchPin,
   resolvePinnedCredential: async () => "test-credential",
  },
 });
 const options = { authority, store, clock, search, browser: { perform: async () => { throw Error("not browser"); } } };
 const host = new CreatorResearchHost(options), signal = new AbortController().signal;
 const failure = { status: "failed", output: { reason: `research_search_${code}` } };
 expect(await host.execute(f.request, signal)).toEqual(failure);
 const reopened = new CreatorResearchHost(options);
 expect(await reopened.lookup(f.request)).toEqual(failure);
 expect(await reopened.execute(f.request, signal)).toEqual(failure);
 expect(fetchResponse).toHaveBeenCalledOnce();
 const owner = await authority.resolve(f.request, "lookup");
 expect(await store.get(owner.grant_id)).toMatchObject({
  usage: { operations: 1, network_requests: 1, unknown_cost_operations: 1, time_ms: 5000 },
  operations: [{ status: "failed" }],
 });
});

it("recovers expired web search evidence without replay or changing its accounting", async () => {
 const f = await fixture(true, "web.search", searchInput);
 const { CreatorResearchAuthority } = await import("../../src/main/creator-research-authority.js");
 const { CreatorResearchHost } = await import("../../src/main/creator-research-host.js");
 const { FileCreationResearchStore } = await import("@onepix/persistence");
 let now = Date.parse("2026-09-27T00:00:00Z");
 const clock = { now: () => new Date(now) }, store = new FileCreationResearchStore(f.root, clock);
 const authority = new CreatorResearchAuthority(f.root);
 const searched = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
 const searchPinned = vi.fn<import("../../src/main/external-search-service.js").ExternalSearchService["searchPinned"]>(async (_pins, _request, _signal, consume) => {
  await consume!({ network_requests: 1, bytes: 24 });
  searched.resolve();
  await finish.promise;
  throw Error("original search response was lost");
 });
 const options = { authority, store, clock, search: { pinConnectors: async () => [searchPin], searchPinned }, browser: { perform: async () => { throw Error("not browser"); } } };
 const host = new CreatorResearchHost(options), signal = new AbortController().signal;
 const running = host.execute(f.request, signal);
 await searched.promise;
 const owner = await authority.resolve(f.request, "lookup"), before = await store.get(owner.grant_id);
 expect(await host.lookup(f.request)).toMatchObject({ status: "unknown" });
 now += 60_001;
 const reopened = new CreatorResearchHost({ ...options, store: new FileCreationResearchStore(f.root, clock) });
 try { expect(await reopened.lookup(f.request)).toMatchObject({ status: "unknown" }); }
 finally { finish.resolve(); }
 expect(await running).toMatchObject({ status: "unknown" });
 expect(await reopened.lookup(f.request)).toEqual({ status: "failed", output: { reason: "research_search_result_unavailable" } });
 expect(await store.get(owner.grant_id)).toEqual(before);
 expect(searchPinned).toHaveBeenCalledOnce();
});

it.each([false,true])("preserves safe page errors only before dispatch (dispatched=%s)",async dispatched=>{
 const f=await fixture(true,"browser.download",{schema_version:1,observed:{page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},element_id:"element_1"});
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{CreatorPageActionError}=await import("../../src/main/creator-browser-scripts.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 let calls=0;
 const host=new CreatorResearchHost({authority:new CreatorResearchAuthority(f.root),store:new FileCreationResearchStore(f.root,f.entry.dependencies.clock),clock:f.entry.dependencies.clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{calls++;if(dispatched)context.markDispatched();throw new CreatorPageActionError("research_stale_element");}}});
 const result=await host.execute(f.request,new AbortController().signal);
 expect(result).toMatchObject(dispatched?{status:"unknown"}:{status:"failed",output:{reason:"research_stale_element"}});
 expect(await host.execute(f.request,new AbortController().signal)).toEqual(result);expect(calls).toBe(1);
});
it("Main fences corrupt original user evidence instead of replacing authority",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 await writeFile(join(f.root,"creation-initializations-v2",recordFileName(f.id)),"{broken");
 await expect(new CreatorResearchAuthority(f.root).resolve(f.request,"dispatch")).rejects.toThrow(/quarantined/);
});

it("Main commits a durable original receipt, restores it without redispatch, and accounts before each network request",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");const {FileCreationResearchStore}=await import("@onepix/persistence");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},store=new FileCreationResearchStore(f.root,clock);let calls=0;
 const browser={perform:async(context:{consume:(usage:{network_requests:number;bytes:number})=>Promise<void>})=>{await context.consume({network_requests:1,bytes:24});calls++;return {text:"Actual host fixture observation"};}};
 const options={authority:new CreatorResearchAuthority(f.root),store,clock,browser,search:{pinConnectors:async()=>{throw Error("browser requires no connector");},searchPinned:async()=>{throw Error("not search");}}};
 const host=new CreatorResearchHost(options),first=await host.execute(f.request,new AbortController().signal);expect(first).toMatchObject({status:"succeeded",output:{text:"Actual host fixture observation"}});
 const restored=new CreatorResearchHost(options);expect(await restored.execute(f.request,new AbortController().signal)).toEqual(first);expect(calls).toBe(1);
 await f.append("changed",{type:"user.message",text:"Stop researching"});expect(await restored.lookup(f.request)).toEqual(first);
 await expect(restored.execute(f.request,new AbortController().signal)).rejects.toThrow("research_original_intent_changed");
 const owner=await options.authority.resolve(f.request,"lookup");expect((await store.get(owner.grant_id))?.usage).toMatchObject({operations:1,network_requests:1,bytes:24});
});

it("Main rechecks a changed user boundary immediately before browser network dispatch",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");const {FileCreationResearchStore}=await import("@onepix/persistence");
 let network=0;const clock={now:()=>new Date("2026-09-27T00:00:00Z")};
 const host=new CreatorResearchHost({authority:new CreatorResearchAuthority(f.root),store:new FileCreationResearchStore(f.root,clock),clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{
  await f.append("cancel-before-network",{type:"user.message",text:"Stop"});await context.consume({network_requests:1,bytes:0});network++;return {};
 }}});
 expect(await host.execute(f.request,new AbortController().signal)).toMatchObject({status:"failed"});expect(network).toBe(0);
 expect(await host.lookup(f.request)).toMatchObject({status:"failed"});
});

it("shares only a not-yet-started research validation cohort while accounting every concurrent request and byte",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},authority=new CreatorResearchAuthority(f.root),resolve=vi.spyOn(authority,"resolve"),store=new FileCreationResearchStore(f.root,clock);let concurrentCalls=0;const serialCalls:number[]=[];
 const host=new CreatorResearchHost({authority,store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{
  const before=resolve.mock.calls.length;
  await Promise.all(Array.from({length:6},()=>context.consume({network_requests:1,bytes:24})));
  concurrentCalls=resolve.mock.calls.length-before;
  await context.revalidate();serialCalls.push(resolve.mock.calls.length-before);
  await context.revalidate();serialCalls.push(resolve.mock.calls.length-before);
  return {text:"Original concurrent evidence"};
 }}});
 expect(await host.execute(f.request,new AbortController().signal)).toMatchObject({status:"succeeded"});
 expect(concurrentCalls).toBe(1);expect(serialCalls).toEqual([2,3]);
 const owner=await authority.resolve(f.request,"lookup");expect((await store.get(owner.grant_id))?.usage).toMatchObject({operations:1,network_requests:6,bytes:144});
});
it.each(["user boundary","cancellation"] as const)("starts a fresh queued cohort for late research checks after final reads and rejects changed %s",async change=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},authority=new CreatorResearchAuthority(f.root),store=new FileCreationResearchStore(f.root,clock),original=authority.resolve.bind(authority),afterFinalReads=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
 let armed=false,probes=0;let results:PromiseSettledResult<void>[]=[];
 const resolve=vi.spyOn(authority,"resolve").mockImplementation(async(raw,phase)=>{
  if(!armed||phase!=="dispatch")return original(raw,phase);
  const n=++probes,result=await original(raw,phase);
  // Both final head/state checks have completed; only publication of their Promise is held.
  if(n===1){afterFinalReads.resolve();await release.promise;}
  return result;
 });
 const host=new CreatorResearchHost({authority,store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{
  armed=true;const first=context.consume({network_requests:1,bytes:11});
  await afterFinalReads.promise;
  const late=Array.from({length:3},()=>context.consume({network_requests:1,bytes:17}));
  const settled=Promise.allSettled([first,...late]);
  try{await f.append("changed-after-final-check",change==="user boundary"?{type:"user.message",text:"Stop researching"}:{type:"continuation.cancel",continuation_id:"research-run",reason:"user_cancelled"});}finally{release.resolve();}
  results=await settled;
  const failure=results[1];if(failure?.status!=="rejected")return {text:"No refusal"};throw failure.reason;
 }}});
 try{await host.execute(f.request,new AbortController().signal);}finally{release.resolve();resolve.mockRestore();}
 expect(results.map(result=>result.status)).toEqual(["fulfilled","rejected","rejected","rejected"]);expect(probes).toBe(2);
 const owner=await original(f.request,"lookup");expect((await store.get(owner.grant_id))?.usage).toMatchObject({operations:1,network_requests:1,bytes:11});
});
it("keeps simultaneous validation cohorts isolated between original research actions",async()=>{
 const a=await fixture(),b=await fixture(true,"browser.open",{url:"https://example.org/"},{root:a.root,id:`task_session_${"e".repeat(26)}`});
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},authority=new CreatorResearchAuthority(a.root),original=authority.resolve.bind(authority),both=Promise.withResolvers<void>(),contexts:import("../../src/main/creator-research-host.js").CreatorResearchBrowserContext[]=[],calls=new Map<string,number>();let armed=false;
 vi.spyOn(authority,"resolve").mockImplementation(async(raw,phase)=>{const task=(raw as typeof a.request).task_session_id;if(armed&&phase==="dispatch")calls.set(task,(calls.get(task)??0)+1);return original(raw,phase);});
 const host=new CreatorResearchHost({authority,store:new FileCreationResearchStore(a.root,clock),clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{
  contexts.push(context);if(contexts.length===2){armed=true;both.resolve();}await both.promise;
  await Promise.all([context.revalidate(),context.revalidate()]);return {text:context.owner.task_session_id};
 }}});
 const results=await Promise.all([host.execute(a.request,new AbortController().signal),host.execute(b.request,new AbortController().signal)]);
 expect(results.map(result=>result.status)).toEqual(["succeeded","succeeded"]);
 expect(calls).toEqual(new Map([[a.id,1],[b.id,1]]));
});

it("keeps a dispatched effect with lost observation unknown and never repeats it",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");const {FileCreationResearchStore}=await import("@onepix/persistence");
 let calls=0;const clock={now:()=>new Date("2026-09-27T00:00:00Z")},store=new FileCreationResearchStore(f.root,clock);
 const host=new CreatorResearchHost({authority:new CreatorResearchAuthority(f.root),store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{await context.consume({network_requests:1,bytes:0});calls++;throw Error("observation_lost_after_effect");}}});
 expect(await host.execute(f.request,new AbortController().signal)).toMatchObject({status:"unknown"});expect(await host.lookup(f.request)).toMatchObject({status:"unknown"});
 expect(await host.execute(f.request,new AbortController().signal)).toMatchObject({status:"unknown"});expect(calls).toBe(1);
 const owner=await host.options.authority.resolve(f.request,"lookup");expect((await store.get(owner.grant_id))?.operations[0]?.status).toBe("reserved");
});

it("preserves and returns the successful receipt when the following ledger write fails",async()=>{
 const f=await fixture();const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");const {FileCreationResearchStore}=await import("@onepix/persistence");
 const records=await import("../../../../packages/persistence/src/agent-record-file.js");const originalWrite=records.writeAgentRecord;
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},store=new FileCreationResearchStore(f.root,clock);let calls=0;
 const host=new CreatorResearchHost({authority:new CreatorResearchAuthority(f.root),store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async()=>{calls++;return {text:"Committed"};}}});
 const failure=vi.spyOn(records,"writeAgentRecord").mockImplementation(async(...args)=>{if(args[1]==="creation-research-v1"&&(args[3] as {operations?:{status:string}[]}).operations?.[0]?.status==="succeeded")throw Error("ledger_write_lost");return originalWrite(...args);});
 try{expect(await host.execute(f.request,new AbortController().signal)).toMatchObject({status:"succeeded",output:{text:"Committed"}});}finally{failure.mockRestore();}
 expect(await host.lookup(f.request)).toMatchObject({status:"succeeded"});expect(calls).toBe(1);
});

it.each(["normal", "lost outcome", "rebound root", "root changed during transfer", "invalid downloaded bytes"])("%s: publishes downloaded bytes through real native Workspace and Artifact owners without a fake pipeline run",async(mode)=>{
 const observed={page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1};
 const f=await fixture(true,"browser.download",{schema_version:1,observed,element_id:"element_1"});
 const {mkdir,readFile}=await import("node:fs/promises"),{resolve}=await import("node:path"),{createHash}=await import("node:crypto");
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost,CommittedResearchResult}=await import("../../src/main/creator-research-host.js"),{CreatorResearchImportHost}=await import("../../src/main/creator-research-import.js");
 const {FileCreationResearchStore,FsArtifactStore,TaskResourceStore,FsProjectRepository,FsTaskStore}=await import("@onepix/persistence");
 const {ProjectFileService}=await import("../../src/main/project-file-service.js"),{ProjectPreviewProtocol}=await import("../../src/main/project-preview-protocol.js"),{WorkspaceAuthority}=await import("../../src/main/workspace-authority.js");
 const {NativeWorkspaceClient}=await import("../../src/native-fs-guard/workspace-client.js"),{testRecordLeaseResolver}=await import("../../../../tests/support/configure-record-lease.js");
 const tasksRoot=join(f.root,"tasks"),globalRoot=join(f.root,"global"),leaseRoot=join(f.root,"leases");await mkdir(globalRoot);await mkdir(leaseRoot);
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},artifacts=new FsArtifactStore(tasksRoot,clock),resources=new TaskResourceStore(tasksRoot),projects=new FsProjectRepository(join(f.root,"projects"));
 const files=new ProjectFileService({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,resources,previewProtocol:new ProjectPreviewProtocol({ ...await productEntryNativeFixture(globalRoot),globalWorkspaceRoot:globalRoot,projects,clock,nextPreviewId:()=>`project_preview_${"a".repeat(26)}`}),agentDocuments:{deleteIfOwned:async()=>false,ingest:async()=>{throw Error("not a document");}},shell:{openPath:async()=>""}});
 const configRoot=join(f.root,"config");await mkdir(configRoot);
 // A tighter live ceiling must never change the immutable identity used by the native import receipt.
 await createAtomicFileAdapter(configRoot,"settings.json").writeAtomic(new TextEncoder().encode(JSON.stringify({
  research:{scope:"browser",budget:{max_operations:2,max_network_requests:null,max_bytes:null,max_time_ms:null}},
 })));
 const authority=new CreatorResearchAuthority(f.root,configRoot),store=new FileCreationResearchStore(f.root,clock),workspaces=new WorkspaceAuthority({root:f.root,tasksRoot,files,now:()=>clock.now().getTime()});
 const imports=new CreatorResearchImportHost({root:f.root,authority,store,workspaces,files,artifacts,clock,native:new NativeWorkspaceClient({leaseRoot,resolver:testRecordLeaseResolver})});
 if(mode==="rebound root"){
  await workspaces.describe(f.id);
  const {FileWorkspaceOwnerStore}=await import("@onepix/persistence"),{writeAgentRecord}=await import("../../../../packages/persistence/src/agent-record-file.js");
  const workspace=(await new FileWorkspaceOwnerStore(f.root).get(f.id))!;
  await writeAgentRecord(f.root,"workspace-owners-v2",f.id,{...workspace,root_identity:"nfi1:windows:0000000000000001:00000000000000000000000000000003"});
 }
 const bytes=mode==="invalid downloaded bytes"?Buffer.from([1,2,3]):await readFile(resolve("packages/media/test/fixtures/composition-style/title-360x640.png"));const source={kind:"download" as const,source_url:"https://example.com/asset.png",observed,retrieved_at:clock.now().toISOString(),content_digest:createHash("sha256").update(bytes).digest("hex"),content_type:"image/png",rights:"unknown" as const};
 let calls=0,nativeEffectMarks=0;let importError:unknown;const host=new CreatorResearchHost({authority,store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{calls++;await imports.prepare(context);await context.consume({network_requests:1,bytes:bytes.length});if(mode==="root changed during transfer"){const current=await files.workspaceRoot({kind:"global"});vi.spyOn(files,"workspaceRoot").mockResolvedValue({...current,revision:current.revision+1});}try{return new CommittedResearchResult(await imports.commit({...context,markDispatched(){nativeEffectMarks++;context.markDispatched();}},bytes,source));}catch(error){importError=error;throw error;}}}});
 const records=await import("../../../../packages/persistence/src/agent-record-file.js"),originalWrite=records.writeAgentRecord;let lostWrites=0;
 const drop=mode==="lost outcome"?vi.spyOn(records,"writeAgentRecord").mockImplementation(async(...args)=>{if(args[1]==="creation-research-v1"&&(args[3] as any).outcome){lostWrites++;throw Error("first_outcome_write_lost");}return originalWrite(...args);}):undefined;
 let result;try{result=await host.execute(f.request,new AbortController().signal);}finally{drop?.mockRestore();}
 if(mode==="root changed during transfer"||mode==="invalid downloaded bytes"){
  expect(result).toEqual({status:"failed",output:{reason:mode==="root changed during transfer"?"research_workspace_root_changed":"research_import_type_invalid"}});
  expect(nativeEffectMarks).toBe(0);expect(await host.lookup(f.request)).toEqual(result);expect(await host.execute(f.request,new AbortController().signal)).toEqual(result);expect(calls).toBe(1);return;
 }
 if(mode==="lost outcome")expect(lostWrites).toBe(1);
 if(importError)throw importError;expect(result.status).toBe("succeeded");if(result.status!=="succeeded")throw Error(JSON.stringify(result));
 const {creationResearchImportSchema}=await import("@onepix/agent-contracts");const publication=creationResearchImportSchema.parse((result.output as any).imported??result.output);expect(nativeEffectMarks).toBe(1);
 expect(await readFile(join(globalRoot,publication.workspace.path))).toEqual(bytes);expect((await resources.resolve(publication.resource)).bytes).toEqual(new Uint8Array(bytes));
 expect(Buffer.from((await artifacts.get(publication.task_id,publication.media!.record.path))!)).toEqual(bytes);expect(await new FsTaskStore(tasksRoot).loadRun(publication.task_id)).toBeUndefined();
 const beforeLookup=await store.get(publication.grant_id);
 expect(await host.lookup(f.request)).toEqual(result);expect(await host.execute(f.request,new AbortController().signal)).toEqual(result);expect(calls).toBe(1);
 if(mode==="lost outcome"){
  expect(await store.get(publication.grant_id)).toEqual(beforeLookup);
  expect(await records.readAgentRecord(f.root,"creation-research-v1",`${publication.grant_id}:${publication.operation_id}`,value=>value,()=>`${publication.grant_id}:${publication.operation_id}`)).toBeUndefined();
  const action=beforeLookup!.operations[0]!;const {started_at,deadline,time_reserved_ms,status,...originalAction}=action;
  await store.reserve(beforeLookup!.grant,{...originalAction,operation_id:"f".repeat(64),action_id:"next-admission"},async()=>{});
  const after=await store.get(publication.grant_id);expect(after!.operations[0]!.status).toBe("succeeded");expect(after!.operations[0]!.deadline).toBe(deadline);expect(after!.usage.time_ms).toBeLessThan(time_reserved_ms+60000);
 }

 const {resolveCreationResearchArtifact}=await import("../../src/utility/task-session/creation-research-artifacts.js"),{materializeCreationPreview}=await import("../../src/utility/task-session/creation-preview.js");
 const resolveImported=()=>resolveCreationResearchArtifact({root:f.root,sessions:f.entry.sessions.store,artifacts},f.id,publication.media!.artifact);
 expect(await resolveImported()).toEqual(publication);
 const current=(await f.entry.sessions.get(f.id))!,document={...current.document,revision:current.document.revision+1,artifacts:[...current.document.artifacts,{id:"imported-source",revision:0,digest:publication.source.content_digest,kind:"image" as const,content:publication.media!.artifact,dependencies:[]}]};
 await f.entry.sessions.reviseDocument({task_session_id:f.id,operation_id:"adopt-original-research",expected_revision:current.revision,document});
 expect((await f.entry.sessions.get(f.id))?.document.artifacts.at(-1)?.digest).toBe(publication.source.content_digest);
 const preview=await materializeCreationPreview({artifacts,clock,verifyOwner:async()=>{if(!await resolveImported())throw Error("missing import");}},publication.media!.artifact);
 expect(Buffer.from((await artifacts.get(preview.task_id,`previews/${preview.digest}.png`))!)).toEqual(bytes);
 await expect(resolveCreationResearchArtifact({root:f.root,sessions:f.entry.sessions.store,artifacts},`task_session_${"e".repeat(26)}`,publication.media!.artifact)).rejects.toThrow("owner_mismatch");

});

it("returns a settled pre-import failure to the Agent without an unknown result or repeated download",async()=>{
 const observed={page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},f=await fixture(true,"browser.download",{schema_version:1,observed,element_id:"element_1"});
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost,RejectedResearchDownload}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},store=new FileCreationResearchStore(f.root,clock);let calls=0;
 const host=new CreatorResearchHost({authority:new CreatorResearchAuthority(f.root),store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{calls++;await context.consume({network_requests:1,bytes:12});return new RejectedResearchDownload("research_workspace_not_authorized");}}});
 const result=await host.execute(f.request,new AbortController().signal);
 expect(result).toEqual({status:"failed",output:{reason:"research_workspace_not_authorized"}});
 expect(await host.lookup(f.request)).toEqual(result);expect(await host.execute(f.request,new AbortController().signal)).toEqual(result);expect(calls).toBe(1);
});

it.each([false,true])("retires expired inactive download evidence without replay or changing accounting (native intent=%s)",async bound=>{
 const observed={page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1},f=await fixture(true,"browser.download",{schema_version:1,observed,element_id:"element_1"});
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 let now=Date.parse("2026-09-27T00:00:00Z"),closed=false,calls=0;
 const clock={now:()=>new Date(now)},store=new FileCreationResearchStore(f.root,clock),authority=new CreatorResearchAuthority(f.root);
 const host=new CreatorResearchHost({authority,store,clock,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},browser:{perform:async context=>{calls++;context.markDispatched();throw Error("original transfer lost");},originalDownloadIsClosed:()=>closed}});
 expect(await host.execute(f.request,new AbortController().signal)).toMatchObject({status:"unknown"});
 closed=true;expect(await host.lookup(f.request)).toMatchObject({status:"unknown"});
 now+=300001;closed=false;expect(await host.lookup(f.request)).toMatchObject({status:"unknown"});
 closed=true;await f.append("retry-download",{type:"user.message",text:"Continue"});
 const owner=await authority.resolve(f.request,"lookup"),before=await store.get(owner.grant_id);
 expect(await host.lookup(f.request)).toEqual({status:"failed",output:{reason:"research_download_session_unavailable"}});
 expect(await store.get(owner.grant_id)).toEqual(before);expect(calls).toBe(1);
 const {FileWorkspaceOwnerStore}=await import("@onepix/persistence"),{researchDigest}=await import("../../src/main/creator-research-authority.js");
 const original=(await f.entry.initializations.get(f.id))!,root_identity="nfi1:windows:0000000000000001:00000000000000000000000000000002";
 const workspace=await new FileWorkspaceOwnerStore(f.root).create({schema_version:2,session_id:f.id,original_sha256:original.identity_digest,source:"initialization",source_operation_id:original.operation_id,task_id:`task_${"b".repeat(26)}`,root_id:"root_global",root_identity,root_revision:0,scope:{kind:"global"},created_at:original.created_at,writable_prefixes:[],revision:0,revoked:false});
 const destination=await store.prepareImportDestination({schema_version:1,grant_id:owner.grant_id,operation_id:owner.operation_id,input_digest:owner.input_digest,task_session_id:f.id,task_id:workspace.task_id,work_id:owner.work_id,workspace_owner_digest:researchDigest(workspace),root_id:workspace.root_id,root_identity,root_revision:0,root_path_digest:researchDigest("/workspace"),output_prefix:`onepix-output/${workspace.task_id}`,phase:"prepared"});
 expect(await host.lookup(f.request)).toMatchObject({status:"failed"});
 const source={kind:"download" as const,source_url:"https://example.com/source.png",observed,retrieved_at:clock.now().toISOString(),content_digest:"f".repeat(64),content_type:"image/png",rights:"unknown" as const};
 const path=`${destination.output_prefix}/research/${owner.operation_id}.png`,operation_id=researchDigest({research_operation:owner.operation_id,kind:"workspace-import"}),binding_sha256=researchDigest({owner:owner.grant_id,action:owner.operation_id,source,root:root_identity,path});
 const nativeImport={schema_version:1 as const,namespace:"workspace-operations-v3" as const,root_path:"/workspace",lease_id:"project_00000000000000000000000000",source,path,byte_count:12,format:{extension:"png" as const,kind:"image" as const},write:{operation_id,binding_sha256},directories:["onepix-output",destination.output_prefix,`${destination.output_prefix}/research`].map(path=>({path,operation_id:researchDigest({operation_id,directory:path}),binding_sha256:researchDigest({binding_sha256,directory:path})}))};
 await store.beginImport(destination,nativeImport);
 const fenced=(await store.getImportDestination(owner.grant_id,owner.operation_id))!;expect(fenced.native_import).toEqual(nativeImport);
 await expect(store.beginImport(fenced,{...nativeImport,path:"unrelated.png"})).rejects.toThrow("research_native_import_conflict");
 if(!bound){
  const {writeAgentRecord}=await import("../../../../packages/persistence/src/agent-record-file.js");
  await writeAgentRecord(f.root,"creation-research-v1",`destination:${owner.grant_id}:${owner.operation_id}`,{...destination,phase:"importing"});
 }
 expect(await host.lookup(f.request)).toMatchObject(bound?{status:"unknown"}:{status:"failed",output:{reason:"research_import_publication_unavailable",retained_files:true}});
 expect(await store.get(owner.grant_id)).toEqual(before);expect(calls).toBe(1);
});

it.each(["normal", "cancelled", "authority changed"])("persists a completed download digest refusal without import or redispatch while retaining its actual network charge: %s",async(mode)=>{
 const observed={page_id:`page_${"e".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1};
 const f=await fixture(true,"browser.download",{schema_version:1,observed,element_id:"element_1",expected_sha256:"0".repeat(64)});
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js"),{CreatorResearchHost}=await import("../../src/main/creator-research-host.js"),{CreatorResearchBrowser}=await import("../../src/main/creator-research-browser.js"),{FileCreationResearchStore}=await import("@onepix/persistence");
 const {browserObservationSchema}=await import("@onepix/research");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")},authority=new CreatorResearchAuthority(f.root),owner=await authority.resolve(f.request,"dispatch"),store=new FileCreationResearchStore(f.root,clock);
 const controller=new AbortController();
 const bytes=new Uint8Array([1,2,3,4]),commit=vi.fn(async()=>{throw Error("digest refusal must not import");});let downloads=0;
 const target={element_id:"element_1",role:"link",name:"Original",research_action:"navigate",href:"https://example.com/asset.png"};
 const raw=()=>({canonical_url:"https://example.com/",title:"Original",text:"Source",links:[{href:target.href,text:target.name}],elements:[target],viewport:{width:800,height:600,device_scale_factor:1}});
 const browser=new CreatorResearchBrowser({clock,ids:{nextPageId:()=>observed.page_id,nextPartitionId:()=>"onepix-research-digest"},resolver:{resolve:async()=>[{address:"93.184.216.34",family:4}]},commit,pages:{create:async options=>({awaitUserAction:async()=>{},close(){},extract:async()=>raw(),load:async()=>{},observe:async()=>raw(),act:async()=>target,download:async(url)=>{expect(await options.authorizeUrl(url,"GET",false,"request")).toBe(true);await options.acceptResponseBytes!(bytes.length);downloads++;if(mode==="cancelled")controller.abort(new Error("original_cancel"));if(mode==="authority changed")await f.append("changed-download-owner",{type:"user.message",text:"Stop"});return {bytes,content_type:"image/png",url};}})}});
 const initial=browserObservationSchema.parse(await browser.perform({owner:{...owner,request:{...owner.request,command:{id:"browser.open",version:"1.0.0"},input:{schema_version:1,url:"https://example.com/"}}},grant_id:owner.grant_id,signal:new AbortController().signal,deadline:"2026-09-27T00:05:00Z",consume:async()=>{},revalidate:async()=>{},markDispatched(){}}));expect(initial.observed).toEqual(observed);
 const options={authority,store,clock,browser,search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}}};
 try{
  const first=await new CreatorResearchHost(options).execute(f.request,controller.signal);
  if(mode!=="normal"){expect(first).toMatchObject({status:"unknown"});expect(await new CreatorResearchHost(options).lookup(f.request)).toMatchObject({status:"unknown"});expect((await store.get(owner.grant_id))?.operations[0]?.status).toBe("reserved");expect(commit).not.toHaveBeenCalled();return;}
  expect(first).toEqual({status:"failed",output:{reason:"research_operation_failed"}});
  const restored=new CreatorResearchHost(options);expect(await restored.lookup(f.request)).toEqual(first);expect(await restored.execute(f.request,new AbortController().signal)).toEqual(first);
  expect(downloads).toBe(1);expect(commit).not.toHaveBeenCalled();
  const saved=await store.get(owner.grant_id);expect(saved?.usage).toMatchObject({operations:1,network_requests:1,bytes:bytes.length});expect(saved?.operations[0]?.status).toBe("failed");
 }finally{browser.dispose();}
});

it("persists a confirmed closed browser-open failure instead of leaving the action unknown", async () => {
 const f = await fixture();
 const { CreatorResearchAuthority } = await import("../../src/main/creator-research-authority.js");
 const { CreatorResearchHost, ClosedResearchOpenError } = await import("../../src/main/creator-research-host.js");
 const { FileCreationResearchStore } = await import("@onepix/persistence");
 const clock = { now: () => new Date("2026-09-27T00:00:00Z") }, store = new FileCreationResearchStore(f.root, clock);
 let calls = 0;
 const host = new CreatorResearchHost({ authority: new CreatorResearchAuthority(f.root), store, clock, search: { pinConnectors: async () => [], searchPinned: async () => { throw Error("not search"); } }, browser: { perform: async context => { context.markDispatched(); calls++; throw new ClosedResearchOpenError(); } } });
 const result = await host.execute(f.request, new AbortController().signal);
 expect(result).toEqual({ status: "failed", output: { reason: "research_browser_open_failed" } });
 expect(await host.lookup(f.request)).toEqual(result);
 expect(await host.execute(f.request, new AbortController().signal)).toEqual(result);
 expect(calls).toBe(1);
});

it.each(["browser.open", "browser.download"])("recovers only an expired closed browser.open, preserving unknown %s effects", async tool => {
 const observed = { page_id: `page_${"a".repeat(32)}`, snapshot_epoch: 1, viewport_epoch: 1 };
 const f = await fixture(true, tool, tool === "browser.open" ? { schema_version: 1, url: "https://example.com/" } : { schema_version: 1, observed, element_id: "element_1" });
 const { CreatorResearchAuthority } = await import("../../src/main/creator-research-authority.js");
 const { CreatorResearchHost } = await import("../../src/main/creator-research-host.js");
 const { FileCreationResearchStore } = await import("@onepix/persistence");
 let now = Date.parse("2026-09-27T00:00:00Z"), calls = 0, closed = false;
 const clock = { now: () => new Date(now) }, store = new FileCreationResearchStore(f.root, clock), authority = new CreatorResearchAuthority(f.root);
 const legacy = new CreatorResearchHost({ authority, store, clock, search: { pinConnectors: async () => [], searchPinned: async () => { throw Error("not search"); } }, browser: { perform: async context => { context.markDispatched(); calls++; throw Error("old page outcome unavailable"); } } });
 expect(await legacy.execute(f.request, new AbortController().signal)).toMatchObject({ status: "unknown" });
 const reopened = new CreatorResearchHost({ ...legacy.options, browser: { perform: async () => { throw Error("must not repeat the original browser action"); }, originalOpenIsClosed: () => closed } });
 expect(await reopened.lookup(f.request)).toMatchObject({ status: "unknown" });
 now += 300001;
 expect(await reopened.lookup(f.request)).toMatchObject({ status: "unknown" });
 closed = true;
 await f.append("retry-user", { type: "user.message", text: "Retry the task" });
 const originalLedger = await store.get((await authority.resolve(f.request, "lookup")).grant_id);
 const recovered = await reopened.lookup(f.request);
 expect(recovered).toMatchObject({ status: tool === "browser.open" ? "failed" : "unknown" });
 const owner = await authority.resolve(f.request, "lookup");
 expect(await store.get(owner.grant_id)).toEqual(originalLedger);
 expect((await store.get(owner.grant_id))!.operations[0]!.status).toBe("reserved");
 expect(await reopened.lookup(f.request)).toEqual(recovered);
 expect(calls).toBe(1);
});

async function switchToReadOnly({root,id}:Awaited<ReturnType<typeof fixture>>){
 const sessions=new FileTaskSessionStore(root);
 const metadata=(await sessions.get(id))!;
 const saved=await sessions.save({...metadata,revision:metadata.revision+1,
  agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]},permission_mode:"read-only"},
 },metadata.revision);
 expect(saved).toBe(true);
}

it.each(["browser.download","browser.screenshot"])("blocks %s on a read-only workspace before dispatch and again before publication",async tool=>{
 const observed={page_id:`page_${"a".repeat(32)}`,snapshot_epoch:1,viewport_epoch:1};
 const f=await fixture(true,tool,{schema_version:1,observed,...(tool==="browser.download"?{element_id:"element_1"}:{})});
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 const {CreatorResearchHost}=await import("../../src/main/creator-research-host.js");
 const {FileCreationResearchStore}=await import("@onepix/persistence");
 const clock={now:()=>new Date("2026-09-27T00:00:00Z")};
 const authority=new CreatorResearchAuthority(f.root);
 let attempts=0,writes=0;
 const host=new CreatorResearchHost({authority,clock,store:new FileCreationResearchStore(f.root,clock),
  search:{pinConnectors:async()=>[],searchPinned:async()=>{throw Error("not search");}},
  browser:{perform:async context=>{
   attempts++;
   await switchToReadOnly(f);
   await context.revalidate();
   writes++;
   return {};
  }},
 });
 const signal=new AbortController().signal;
 const result=await host.execute(f.request,signal);
 expect(attempts).toBe(1);
 expect(writes).toBe(0);
 expect(result.status).toBe("failed");
 await expect(host.execute(f.request,signal)).rejects.toThrow("research_action_not_authorized");
 expect(attempts).toBe(1);
 expect(await host.lookup(f.request)).toEqual(result);
});

it("keeps an authorized browser read available in a read-only workspace",async()=>{
 const f=await fixture();
 await switchToReadOnly(f);
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 await expect(new CreatorResearchAuthority(f.root).resolve(f.request,"dispatch")).resolves.toMatchObject({authorization});
});

it("restricts dispatch by current research preferences and the last user instruction without losing receipts",async()=>{
 const {layout}=await searchHome();
 const {CreatorResearchAuthority}=await import("../../src/main/creator-research-authority.js");
 const host=new CreatorResearchAuthority(layout.agentRoot,layout.configRoot);
 const f=await fixture(true,"browser.open",undefined,{root:layout.agentRoot});
 const offline=await fixture(true,"browser.open",undefined,{root:layout.agentRoot,id:"task_session_"+"o".repeat(26),text:"这次不要联网"});
 await expect(host.resolve(offline.request,"dispatch")).rejects.toThrow("research_action_not_authorized");
 const settings=createAtomicFileAdapter(layout.configRoot,"settings.json");
 for(const body of ['{"research":{"scope":"search"}}','{','{"research":{"scope":"other"}}']){
  await settings.writeAtomic(new TextEncoder().encode(body));
  await expect(host.resolve(f.request,"dispatch")).rejects.toThrow("research_action_not_authorized");
  expect((await host.resolve(f.request,"lookup")).authorization).toEqual(authorization);
 }
 await settings.writeAtomic(new TextEncoder().encode(JSON.stringify({research:{scope:"browser",budget:{max_operations:1,max_network_requests:null,max_time_ms:null,max_bytes:4}}})));
 expect(await host.resolve(f.request,"dispatch")).toMatchObject({authorization,budgetLimit:{max_operations:1,max_bytes:4,max_time_ms:300000}});
});
