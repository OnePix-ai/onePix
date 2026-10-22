// @vitest-environment happy-dom
import {cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {afterEach, expect, it, vi} from "vitest";
import {useState} from "react";
import type {ProjectId} from "@onepix/domain";
import type {OnePixApi} from "../../src/preload/api.js";
import {AssetProjectReads} from "../../src/renderer/src/features/tasks/AssetProjectReads.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";

const id=(letter:string)=>`project_${letter.repeat(26)}` as ProjectId;
const rows:Awaited<ReturnType<OnePixApi["project"]["list"]>>=[{schema_version:1,revision:0,project_id:id("a"),display_name:"Current project",availability:"available"},{schema_version:1,revision:0,project_id:id("b"),display_name:"Source project",availability:"available"},{schema_version:1,revision:0,project_id:id("c"),display_name:"Offline project",availability:"missing"}];
afterEach(cleanup);
function host(initial:ProjectId[]=[]) {
 const changed=vi.fn();
 const api={list:vi.fn(async()=>rows)};
 function Host(){const [selected,setSelected]=useState(initial);return <AssetProjectReads api={api} currentProject={id("a")} selected={selected} disabled={false} onChange={next=>{changed(next);setSelected(next);}}/>;}
 const view=render(<LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async value=>value}} systemLanguages={["en-US"]}><Host/></LocaleProvider>);
 return {...view,changed};
}
it("keeps project checkboxes in a source popover and grants only the checked other project",async()=>{
 const h=host();
 const trigger=await screen.findByRole("button",{name:"Reference other project materials"});
 expect(screen.queryByRole("checkbox")).toBeNull();
 fireEvent.click(trigger);
 const dialog=await screen.findByRole("dialog",{name:"Reference other project materials"});
 expect(dialog.closest(".agent-skill-picker__backdrop")?.parentElement).toBe(document.body);
 expect(within(dialog).queryByRole("checkbox",{name:"Current project"})).toBeNull();
 const source=await within(dialog).findByRole("checkbox",{name:"Source project"});
 fireEvent.click(source);
 expect(h.changed).toHaveBeenLastCalledWith([id("b")]);
 expect(source).toHaveProperty("checked",true);
 expect(within(dialog).getByRole("checkbox",{name:/Offline project/})).toHaveProperty("disabled",true);
 fireEvent.keyDown(document,{key:"Escape"});
 expect(screen.queryByRole("dialog")).toBeNull();
 expect(document.activeElement).toBe(trigger);
 fireEvent.click(trigger);
 expect(await screen.findByRole("checkbox",{name:"Source project"})).toHaveProperty("checked",true);
 fireEvent.pointerDown(document.querySelector(".agent-skill-picker__backdrop")!);
 expect(screen.queryByRole("dialog")).toBeNull();
});
it("keeps missing saved grants removable and closes when controls become locked",async()=>{
 const change=vi.fn(),api={list:vi.fn(async()=>rows)};
 const view=render(<AssetProjectReads api={api} currentProject={id("a")} selected={[id("z")]} disabled={false} onChange={change}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Reference other project materials"}));
 const missing=await screen.findByRole("checkbox",{name:"Unavailable project"});
 expect(missing).toHaveProperty("checked",true);
 fireEvent.click(missing);expect(change).toHaveBeenCalledWith([]);
 view.rerender(<AssetProjectReads api={api} currentProject={id("a")} selected={[id("z")]} disabled onChange={change}/>);
 await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
});
it("surfaces a safe load failure and lets users retry without dropping saved grants",async()=>{
 const api={list:vi.fn().mockRejectedValueOnce(Error("secret-provider-token")).mockResolvedValue(rows)};
 const change=vi.fn();render(<AssetProjectReads api={api} selected={[id("b")]} disabled={false} onChange={change}/>);
 fireEvent.click(await screen.findByRole("button",{name:"Reference other project materials"}));
 expect(await screen.findByRole("alert")).toHaveProperty("textContent","Project materials could not be loaded");
 expect(document.body.textContent).not.toContain("secret-provider-token");
 fireEvent.click(screen.getByRole("button",{name:"Retry"}));
 expect(await screen.findByRole("checkbox",{name:"Source project"})).toHaveProperty("checked",true);
 expect(change).not.toHaveBeenCalled();
});
