// @vitest-environment happy-dom
import {cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {useState} from "react";
import {compileMaterialText} from "@onepix/application";
import {MAX_CREATION_ASSET_REFERENCES, creationAssetReferenceKey, type AssetVersionRefV1, type ProjectId, type ResourceScope} from "@onepix/domain";
import type {MaterialActionV1} from "@onepix/contracts";
import type {OnePixApi} from "../../src/preload/api.js";
import {AgentMaterialPicker, useMaterialReferenceLabels} from "../../src/renderer/src/features/tasks/AgentMaterialPicker.js";

const id = (letter:string) => `project_${letter.repeat(26)}` as ProjectId;
const projects: Awaited<ReturnType<OnePixApi["project"]["list"]>> = [
  {schema_version:1,revision:0,project_id:id("a"),display_name:"Forest",availability:"available"},
  {schema_version:1,revision:0,project_id:id("b"),display_name:"Meadow",availability:"available"},
  {schema_version:1,revision:0,project_id:id("c"),display_name:"Hills",availability:"missing"},
];
const ref = (scope: ResourceScope, asset_id = "shared", revision = 2): AssetVersionRefV1 =>
  ({scope, asset_id, revision, digest:"a".repeat(64)});
const globalRef = ref({kind:"global"});
const current = ref({kind:"project",project_id:id("a")});
const other = ref({kind:"project",project_id:id("b")});
const rows = [
  {name:"Sky",version:globalRef,kind:"image"},
  {name:"Rain",version:current,kind:"audio"},
  {name:"Birds",version:other,kind:"video"},
].map(row => ({...row,description:"",source:"manual",reference_count:0,updated_at:null}));

function catalogSettings({target,action}:{target:{project_id?:ProjectId};action:{action:MaterialActionV1}}) {
  const request = action.action;
  if (request.kind !== "list") throw Error("Unexpected detail request");
  const scope = target.project_id ? {kind:"project",project_id:target.project_id} : {kind:"global"};
  const items = rows.filter(row => JSON.stringify(row.version.scope) === JSON.stringify(scope) &&
    row.name.toLowerCase().includes(request.filter.query.toLowerCase()));
  return {kind:"settings",value:{kind:"material",value:{kind:"page",scope,catalog_revision:2,offset:0,items,total_count:items.length}}};
}
afterEach(cleanup);

function host(initial: AssetVersionRefV1[] = [], run:(input:Parameters<typeof catalogSettings>[0])=>unknown = catalogSettings) {
  const changed = vi.fn();
  const settings = vi.fn(async (input:Parameters<typeof catalogSettings>[0]) => run(input));
  const list = vi.fn(async () => projects);
  const api = {project:{list,materialScopes:async()=>[id("a"),id("z")]}, taskResources:{settings} as unknown as OnePixApi["taskResources"]};
  function Host({disabled=false,currentProject=id("a")}:{disabled?:boolean;currentProject?:ProjectId}) {
    const [selected,setSelected]=useState(initial);
    const labels = useMaterialReferenceLabels(api, selected);
    return <><AgentMaterialPicker api={api} currentProject={currentProject} selected={selected} disabled={disabled}
      onChange={next=>{changed(next);setSelected(next);}}/>
      <output>{selected.map(item=>labels.get(creationAssetReferenceKey(item))).join(", ")}</output></>;
  }
  return {...render(<Host/>),changed,list,settings,Host};
}

it("selects exact global, current and other project materials in one draft, applying only on close", async () => {
  const h = host();
  const trigger = screen.getByRole("button",{name:"Reference materials"});
  expect(h.settings).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog",{name:"Reference materials"});
  expect(dialog.closest(".agent-skill-picker__backdrop")?.parentElement).toBe(document.body);
  const pick = within(dialog);
  fireEvent.click(await pick.findByRole("checkbox",{name:/Sky/}));
  expect(pick.getByRole("checkbox", {name:/Sky.*Version 2/})).toBeDefined();
  fireEvent.click(pick.getByRole("checkbox",{name:/Rain/}));
  expect(pick.getByRole("option",{name:/Current project.*Forest/})).toBeDefined();
  expect(pick.getByRole("option",{name:"Meadow"})).toBeDefined();
  expect(pick.getByRole("option",{name:/Hills/})).toBeDefined();
  expect(pick.getByRole("option",{name:/Removed project/})).toBeDefined();
  expect(pick.queryByRole("checkbox",{name:"Meadow"})).toBeNull();
  fireEvent.change(pick.getByRole("combobox",{name:"Scope"}),{target:{value:id("b")}});
  fireEvent.change(pick.getByRole("searchbox"),{target:{value:"birds"}});
  fireEvent.click(await pick.findByRole("checkbox",{name:/Birds/}));
  expect(pick.queryByRole("checkbox",{name:/Sky/})).toBeNull();
  fireEvent.click(pick.getByRole("button",{name:"Clear search"}));
  expect(pick.getByRole("searchbox")).toHaveProperty("value", "");
  expect(await pick.findByRole("checkbox",{name:/Birds/})).toHaveProperty("checked",true);
  expect(h.changed).not.toHaveBeenCalled();
  fireEvent.keyDown(document,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(h.changed).toHaveBeenCalledExactlyOnceWith([globalRef,current,other]);
  expect(await screen.findByText("Sky, Rain, Birds")).toBeDefined();
  expect(h.settings.mock.calls.every(([input])=>input.action.action.kind==="list")).toBe(true);
  fireEvent.click(trigger);
  const bird = await screen.findByRole("checkbox",{name:/Birds/});
  expect(bird).toHaveProperty("checked",true);
  fireEvent.click(bird);
  fireEvent.pointerDown(document.querySelector(".agent-skill-picker__backdrop")!);
  expect(h.changed).toHaveBeenLastCalledWith([globalRef,current]);
});

it("explains semantic matches and keeps only exact versions in the draft and local selection", async () => {
  const h = host([], input => {
    const action = input.action.action;
    if (input.target.project_id !== id("b") || action.kind !== "list" ||
        action.filter.match !== "semantic" || action.filter.query !== "flock") return catalogSettings(input);
    return {kind:"settings",value:{kind:"material",value:{
      kind:"page", scope:other.scope, catalog_revision:2, offset:0, total_count:1,
      items:[{...rows[2],match:{score:0.79,terms:["birds","wings"]}}],
    }}};
  });
  fireEvent.click(screen.getByRole("button",{name:"Reference materials"}));
  const picker=within(screen.getByRole("dialog"));
  await picker.findByRole("checkbox",{name:/Birds/});
  const toggle=picker.getByRole("checkbox",{name:"Semantic search"});
  expect(toggle).toHaveProperty("checked",false);
  fireEvent.change(picker.getByRole("combobox",{name:"Scope"}),{target:{value:id("b")}});
  fireEvent.change(picker.getByRole("searchbox"),{target:{value:"flock"}});
  await picker.findByText("No matching materials.");
  fireEvent.click(toggle);
  const match=await picker.findByText("Matched birds · wings");
  expect(match.title).toBe("Matched birds · wings");
  expect(picker.queryByText(/79%/)).toBeNull();
  expect(picker.getByText("Ranked by relevance within each scope")).toBeDefined();
  fireEvent.click(picker.getByRole("checkbox",{name:/Birds/}));
  fireEvent.change(picker.getByRole("combobox",{name:"Scope"}),{target:{value:"selected"}});
  expect(picker.queryByRole("checkbox",{name:"Semantic search"})).toBeNull();
  expect(picker.queryByText(/Matched birds/)).toBeNull();
  fireEvent.click(picker.getByRole("button",{name:"Clear search"}));
  expect(await picker.findByRole("checkbox",{name:/Birds/})).toHaveProperty("checked",true);
  fireEvent.click(picker.getByRole("button",{name:"Close"}));
  expect(h.changed).toHaveBeenCalledExactlyOnceWith([other]);
});

it("keeps saved missing references removable and discards pending changes when the composer locks", async () => {
  const missing = ref({kind:"project",project_id:id("d")},"removed");
  const h = host([missing]);
  const trigger = screen.getByRole("button",{name:"Reference materials"});
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("checkbox",{name:/Sky/}));
  h.rerender(<h.Host disabled/>);
  await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
  expect(h.changed).not.toHaveBeenCalled();
  h.rerender(<h.Host/>);
  fireEvent.click(trigger);
  expect(await screen.findByRole("checkbox",{name:/Sky/})).toHaveProperty("checked",false);
  fireEvent.change(screen.getByRole("combobox",{name:"Scope"}),{target:{value:"selected"}});
  const choice = screen.getByRole("checkbox",{name:/removed/});
  expect(choice).toHaveProperty("checked",true);
  fireEvent.click(choice);
  fireEvent.click(screen.getByRole("button",{name:"Close"}));
  expect(h.changed).toHaveBeenCalledExactlyOnceWith([]);
});

it("shows safe load failures and retries without committing any selection",async()=>{
  const h = host();
  h.list.mockRejectedValueOnce(Error("private-token"));
  fireEvent.click(screen.getByRole("button",{name:"Reference materials"}));
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(document.body.textContent).not.toContain("private-token");
  fireEvent.click(screen.getByRole("button",{name:"Retry"}));
  expect(await screen.findByRole("checkbox",{name:/Rain/})).toBeDefined();
  fireEvent.click(screen.getByRole("button",{name:"Close"}));
  expect(h.changed).not.toHaveBeenCalled();
});

it("keeps selected rows removable at the same limit as creation authorization",async()=>{
  const h = host([globalRef,...Array.from({length:MAX_CREATION_ASSET_REFERENCES-1},(_,i)=>ref({kind:"global"},`other_${i}`))]);
  fireEvent.click(screen.getByRole("button",{name:"Reference materials"}));
  const rain = await screen.findByRole("checkbox",{name:/Rain/});
  expect(rain).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByRole("checkbox",{name:/Sky/}));
  expect(rain).toHaveProperty("disabled",false);
  fireEvent.click(rain);
  fireEvent.click(screen.getByRole("button",{name:"Close"}));
  expect(h.changed.mock.calls[0]?.[0]).toHaveLength(MAX_CREATION_ASSET_REFERENCES);
});

it("retains the first page selections while loading later scoped versions and suppresses stale scopes", async()=>{
  const extra = ref({kind:"global"},"other");
  const cursor = {catalog_revision:2, offset:1, query_digest:"e".repeat(64)};
  const h = host([], input => {
    if (input.target.project_id || input.action.action.kind !== "list") return catalogSettings(input);
    const next = input.action.action.filter.cursor;
    if (next) expect(next).toEqual(cursor);
    return {kind:"settings",value:{kind:"material",value:{
      kind:"page",scope:globalRef.scope,catalog_revision:2,offset:next?.offset ?? 0,total_count:2,
      items:next ? [{...rows[0],name:"Cloud",version:extra}] : [rows[0]],...(!next && {next_cursor:cursor}),
    }}};
  });
  fireEvent.click(screen.getByRole("button",{name:"Reference materials"}));
  fireEvent.click(await screen.findByRole("checkbox",{name:/Sky/}));
  fireEvent.click(screen.getByRole("button",{name:"Load more"}));
  fireEvent.click(await screen.findByRole("checkbox",{name:/Cloud/}));
  expect(screen.getByRole("checkbox",{name:/Sky/})).toHaveProperty("checked",true);
  h.rerender(<h.Host currentProject={id("b")}/>);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(h.changed).not.toHaveBeenCalled();
});

it("restores a saved name only for the exact selected version", async()=>{
  const {manifest} = await compileMaterialText({
    scope:globalRef.scope, asset_id:"guide", name:"Guide", description:"", text:"Private material contents",
  });
  const version = {...manifest.asset,digest:"b".repeat(64)};
  const stale = {...version,digest:"c".repeat(64)};
  const h = host([version,stale], () => ({kind:"settings",value:{
    kind:"read_asset",version,manifest,current_version:version,archived:false,lifecycle_revision:0,files_verified:false,
  }}));
  await waitFor(()=>expect(screen.getByRole("status").textContent).toBe("Guide, "));
  expect(h.settings).toHaveBeenCalledTimes(2);
  expect(h.settings).toHaveBeenCalledWith({target:{kind:"workspace"},action:{kind:"read_asset",version}});
  expect(document.body.textContent).not.toContain("Private material contents");
});

it("recovers a synchronous project lookup failure and keeps the global picker available",async()=>{
  const h = host();
  h.list.mockImplementationOnce(()=>{throw Error("private-token");});
  fireEvent.click(screen.getByRole("button",{name:"Reference materials"}));
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(screen.queryByText("private-token")).toBeNull();
  expect(await screen.findByRole("checkbox",{name:/Sky/})).toBeDefined();
});
