// @vitest-environment happy-dom
import {useState} from "react";
import {afterEach, expect, it, vi} from "vitest";
import {cleanup, fireEvent, render, screen} from "@testing-library/react";
import type {OnePixApi} from "../../src/preload/api.js";
import {useTaskHistory} from "../../src/renderer/src/features/tasks/TaskHistory.js";
import {matchInputSource} from "@onepix/dsh-integration/client";
afterEach(cleanup);
const item = {sequence:8, task_session_id:"earlier", display_title:"Episode one", role:"user", archived:true,
  sha256:"d".repeat(64), turn:2, excerpt:"Keep the jump low", offset:700};
it("uses DSH token boundaries and ignores URLs and email addresses", () => {
  expect(matchInputSource("hello @window")).toMatchObject({trigger:"@",query:"window",start:6});
  expect(matchInputSource("/cut")).toMatchObject({trigger:"/",query:"cut"});
  expect(matchInputSource("mail@example.com")).toBeNull();
  expect(matchInputSource("https://example.org")).toBeNull();
});
it("only attaches an explicitly selected reference, with source digest and archive consent",async()=>{
 const get = vi.fn(async ({history})=>({history:{items:history.include_archived?[item]:[]}}));
 function Draft({readOnly=false}:{readOnly?:boolean}){
  const [text,onChange] = useState("See @jump");
  const history = useTaskHistory({api:{taskSession:{get}} as unknown as OnePixApi, taskId:"current", projectId:"project",
   text,onChange, disabled:false,readOnly,onPickSource:vi.fn()});
  return <>{history.button}{history.header}<output>{text}{JSON.stringify(history.references)}</output></>;
 }
 const view = render(<Draft/>);
 fireEvent.click(screen.getByRole("button",{name:"Search project conversations"}));
 fireEvent.click(await screen.findByLabelText("Include archived tasks"));
 fireEvent.click(await screen.findByText(item.excerpt));
 expect(screen.getByRole("status").textContent).not.toContain(item.sha256);
 fireEvent.click(await screen.findByRole("button",{name:"Quote message"}));
 expect(screen.getByRole("status").textContent).toContain("See [");
 expect(screen.getByRole("status").textContent).toContain(item.sha256);
 expect(screen.getByRole("status").textContent).toContain('"include_archived":true');
 expect(screen.getByRole("status").textContent).toContain('"offset":700');
 expect(screen.getByRole("status").textContent).not.toContain(item.excerpt);
 expect(get).toHaveBeenCalledWith(expect.objectContaining({history:expect.objectContaining({scope:"project",query:"jump"})}));
 view.rerender(<Draft readOnly/>);
 fireEvent.click(screen.getByRole("button",{name:/Remove quote from/u}));
 fireEvent.click(screen.getByRole("button",{name:"Conversation history"}));
 expect(screen.getByRole("status").textContent).not.toContain(item.sha256);
 fireEvent.click(screen.getByRole("button",{name:"Other tasks"}));
 fireEvent.click(screen.getByLabelText("Include archived tasks"));
 fireEvent.click(await screen.findByText(item.excerpt));
 expect(await screen.findByRole("button",{name:"Quote message"})).toHaveProperty("disabled",true);
});

it("drops the previous workspace's references and does not quote a changed context", async () => {
  const get = vi.fn(async ({history})=>({history:{items:[history.mode==="context"?{...item,sha256:"b".repeat(64)}:item]}}));
  function Draft({id}:{id:string}){
    const history = useTaskHistory({api:{taskSession:{get}} as unknown as OnePixApi, taskId:id, projectId:"p",
      text:"See @jump",onChange:vi.fn(),disabled:false,onPickSource:vi.fn()});
    return <>{history.button}{history.header}<output>{JSON.stringify(history.references)}</output></>;
  }
  const view = render(<Draft id="one"/>);
  fireEvent.click(screen.getByRole("button",{name:"Search project conversations"}));
  fireEvent.click(await screen.findByText(item.excerpt));
  await screen.findByRole("alert");
  expect(screen.queryByRole("button",{name:"Quote message"})).toBeNull();
  view.rerender(<Draft id="two"/>);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("[]");
});
