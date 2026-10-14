// @vitest-environment happy-dom
import {act,cleanup,render,screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {projectFolderSelectionSchema,rendererProjectSummarySchema,type RendererProjectSummaryV1} from "@onepix/contracts";
import {useState} from "react";
import {afterEach,expect,it,vi} from "vitest";
import type {OnePixApi} from "../../src/preload/api.js";
import {CreateProjectDialog} from "../../src/renderer/src/features/projects/CreateProjectDialog.js";
import {LocaleProvider} from "../../src/renderer/src/localization/LocaleProvider.js";

const selection=projectFolderSelectionSchema.parse({derived_display_name:"Fresh mixed project",selection_id:`project_selection_${"c".repeat(26)}`,expires_at:"2099-01-01T00:00:00.000Z"});
const created=rendererProjectSummarySchema.parse({availability:"available",display_name:"Fresh mixed project",project_id:`project_${"d".repeat(26)}`,revision:0,schema_version:1});
afterEach(cleanup);
function harness(){
 let resolve!:(value:RendererProjectSummaryV1)=>void,reject!:(reason:unknown)=>void;
 const pending=new Promise<RendererProjectSummaryV1>((yes,no)=>{resolve=yes;reject=no;});
 const onCreated=vi.fn();const create=vi.fn<OnePixApi["project"]["create"]>(()=>pending);
 function Mounted(){const [open,setOpen]=useState(true);return <LocaleProvider settings={{get:async()=>({ui_language:"en-US"}),update:async next=>next}}>{open?<CreateProjectDialog api={{create} as unknown as OnePixApi["project"]} selection={selection} expired={false} onCreated={project=>{onCreated(project);setOpen(false);}} onCancel={()=>{}} onPickAgain={()=>{}}/>:<p>Current project: {created.display_name}</p>}</LocaleProvider>;}
 render(<Mounted/>);return {create,onCreated,resolve,reject,pending};
}
it("click completion is not asynchronous project completion",async()=>{
 const h=harness();await userEvent.click(await screen.findByRole("button",{name:"Create and open"}));
 expect(h.create).toHaveBeenCalledWith(selection.selection_id,"Fresh mixed project");
 expect(screen.getByRole("dialog",{name:"Create folder project"})).toBeDefined();
 expect(h.onCreated).not.toHaveBeenCalled();expect((screen.getByRole("button",{name:"Create and open"}) as HTMLButtonElement).disabled).toBe(true);
 await act(async()=>{h.resolve(created);await h.pending;});
 expect(h.onCreated).toHaveBeenCalledExactlyOnceWith(created);
 expect(screen.queryByRole("dialog")).toBeNull();
 expect(screen.getByText("Current project: Fresh mixed project")).toBeDefined();
});
it("a rejected current create leaves the real dialog open with an explicit failure",async()=>{
 const h=harness();await userEvent.click(await screen.findByRole("button",{name:"Create and open"}));
 await act(async()=>{h.reject(Error("controlled project create rejection"));try{await h.pending;}catch{}});
 expect(await screen.findByRole("alert")).toBeDefined();expect(screen.getByRole("dialog")).toBeDefined();expect(h.onCreated).not.toHaveBeenCalled();
 expect((screen.getByRole("button",{name:"Create and open"}) as HTMLButtonElement).disabled).toBe(false);
});
