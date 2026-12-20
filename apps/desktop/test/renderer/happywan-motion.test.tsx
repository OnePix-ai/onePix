// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImageToVideoForm } from "../../src/renderer/src/features/tasks/ImageToVideoForm.js";
import type { WorkspaceScopedOnePixApi } from "../../src/renderer/src/features/tasks/task-creation-api.js";

afterEach(cleanup);

it("submits a media-only HappyWan extension from the motion form with original format and last-frame options", async () => {
  const selection = {model_id:"happywan", provider_id:"dashscope", profile_id:"provider_profile_01j00000000000000000000000"};
  const start = vi.fn(async () => ({task_id:"task_motion"}));
  const api = {providers:{i2vCatalog:async () => [{selection, source:"direct", display_name:"HappyWan"}]},
    task:{prepare:async () => ({task_id:"task_motion"}),start}} as unknown as WorkspaceScopedOnePixApi;
  render(<ImageToVideoForm active={false} api={api} capabilityCatalog={{entries:[{...selection, alias:"Production",capability:"video",enabled:true,verified:true,model_display_name:"HappyWan",provider_display_name:"DashScope"}], defaults:{video:selection}} as never}
    capabilityCatalogLoading={false} onStarting={()=>{}} onStarted={()=>{}} onStartFailed={()=>{}} prepareCycle={0} utilityReady workflowCatalogRevision={0}/>);
  fireEvent.change(await screen.findByLabelText("Generation mode"), {target:{value:"extend"}});
  fireEvent.change(screen.getByLabelText("Media URL"), {target:{value:"https://media.example.test/base.mp4"}});
  fireEvent.click(screen.getByRole("button",{name:"Add URL"}));
  fireEvent.change(screen.getByLabelText("Output format"), {target:{value:"mov"}});
  fireEvent.click(screen.getByLabelText("Save last frame"));
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion", expect.objectContaining({input:expect.objectContaining({
    prompt:"", media:[{kind:"reference_video",url:"https://media.example.test/base.mp4"}],
    parameters:expect.objectContaining({reference_task_type:"extend",output_format:"mov",return_last_frame:true,ratio:"adaptive",duration:-1}),
  })})));
});

it("shows the Wan video edit role, adds the source URL and sends the chosen duration", async () => {
  const selection = {model_id:"wan2.7-videoedit", provider_id:"dashscope", profile_id:"provider_profile_01j00000000000000000000000"};
  const start = vi.fn(async () => ({task_id:"task_motion"}));
  const api = {providers:{i2vCatalog:async () => [{selection, source:"direct", display_name:selection.model_id,
    media_roles:["first_clip","reference_image"], parameter_options:{duration:[0,2,3,4,5],resolution:["720P","1080P"]},local_video_upload:false}]},
    task:{prepare:async () => ({task_id:"task_motion"}),start}} as unknown as WorkspaceScopedOnePixApi;
  render(<ImageToVideoForm active={false} api={api} capabilityCatalog={{entries:[{...selection, alias:"Production",capability:"video",enabled:true,verified:true,model_display_name:selection.model_id,provider_display_name:"DashScope"}], defaults:{video:selection}} as never}
    capabilityCatalogLoading={false} onStarting={()=>{}} onStarted={()=>{}} onStartFailed={()=>{}} prepareCycle={0} utilityReady workflowCatalogRevision={0}/>);
  expect((await screen.findByLabelText("Input role") as HTMLSelectElement).value).toBe("first_clip");
  expect(screen.queryByRole("button",{name:"Add file"})).toBeNull();
  expect(screen.queryByLabelText("Generation mode")).toBeNull();
  fireEvent.change(screen.getByRole("textbox",{name:"Media URL"}), {target:{value:"https://media.example.test/base.mp4"}});
  fireEvent.click(screen.getByRole("button",{name:"Add URL"}));
  fireEvent.change(screen.getByLabelText("Duration"), {target:{value:"4"}});
  fireEvent.change(screen.getByRole("textbox",{name:/motion prompt/i}), {target:{value:"Replace the sky"}});
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion", expect.objectContaining({input:expect.objectContaining({
    prompt:"Replace the sky", media:[{kind:"first_clip",url:"https://media.example.test/base.mp4"}],parameters:{duration:4},
  })})));
});

it("adds a local Seedance video when hosting is enabled and preserves the selected controls", async () => {
  const selection = {model_id:"doubao-seedance-2-0-260128",provider_id:"volcengine-ark",profile_id:"provider_profile_01j00000000000000000000000"};
  const resource = {schema_version:1,task_id:"task_motion",id:`res_${"a".repeat(26)}`,digest:"b".repeat(64)};
  const select = vi.fn(async () => ({display_name:"clip.mov",resource}));
  const start = vi.fn(async () => ({task_id:"task_motion"}));
  const api = {providers:{i2vCatalog:async () => [{selection,source:"direct",display_name:"Seedance",local_video_upload:true,
    media_roles:["first_frame","reference_video"],parameter_options:{ratio:["16:9","9:16"],resolution:["480p","720p"],duration:[4,5,6]}}]},
    resource:{select},task:{prepare:async () => ({task_id:"task_motion"}),start}} as unknown as WorkspaceScopedOnePixApi;
  render(<ImageToVideoForm active={false} api={api} capabilityCatalog={{entries:[{...selection,alias:"Production",capability:"video",enabled:true,verified:true,model_display_name:"Seedance",provider_display_name:"Ark"}],defaults:{video:selection}} as never}
    capabilityCatalogLoading={false} onStarting={()=>{}} onStarted={()=>{}} onStartFailed={()=>{}} prepareCycle={0} utilityReady workflowCatalogRevision={0}/>);
  fireEvent.change(await screen.findByLabelText("Input role"), {target:{value:"reference_video"}});
  fireEvent.click(screen.getByRole("button",{name:"Add file"}));
  await screen.findByText(/clip.mov/);
  expect(select).toHaveBeenCalledWith("task_motion","video","seedance-video");
  fireEvent.change(screen.getByLabelText("Aspect ratio"),{target:{value:"9:16"}});
  fireEvent.change(screen.getByLabelText("Resolution"),{target:{value:"480p"}});
  fireEvent.change(screen.getByRole("textbox",{name:/motion prompt/i}),{target:{value:"Change the season"}});
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion",expect.objectContaining({
    input:expect.objectContaining({media:[{kind:"reference_video",resource}],parameters:{ratio:"9:16",resolution:"480p"}})
  })));
});

function renderBailianMotion(model_id: string, media_roles: string[]) {
  const selection = {model_id,provider_id:"dashscope",profile_id:"provider_profile_01j00000000000000000000000"};
  const start = vi.fn(async () => ({task_id:"task_motion"}));
  const api = {providers:{i2vCatalog:async () => [{selection,source:"direct",display_name:model_id,media_roles}]},
    task:{prepare:async () => ({task_id:"task_motion"}),start}} as unknown as WorkspaceScopedOnePixApi;
  render(<ImageToVideoForm active={false} api={api} capabilityCatalog={{entries:[{...selection,alias:"China",capability:"video",enabled:true,verified:true,model_display_name:model_id,provider_display_name:"DashScope"}],defaults:{video:selection}} as never}
    capabilityCatalogLoading={false} onStarting={()=>{}} onStarted={()=>{}} onStartFailed={()=>{}} prepareCycle={0} utilityReady workflowCatalogRevision={0}/>);
  return start;
}

it("sends a Kling 4 middle frame through the ordered motion form", async () => {
  const start = renderBailianMotion("kling/kling-v4-video-generation", ["first_frame","middle_frame","last_frame"]);
  fireEvent.change(await screen.findByLabelText("Input role"),{target:{value:"middle_frame"}});
  fireEvent.change(screen.getByLabelText("Media URL"),{target:{value:"https://example.org/middle.png"}});
  fireEvent.click(screen.getByRole("button",{name:"Add URL"}));
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion",expect.objectContaining({input:expect.objectContaining({
    prompt:"",images:[],media:[{kind:"middle_frame",url:"https://example.org/middle.png"}],
  })})));
});

it("offers a negative prompt on Kling 3", async () => {
  const start = renderBailianMotion("kling/kling-v3-video-generation", ["first_frame", "last_frame"]);
  fireEvent.change(await screen.findByRole("textbox", {name:/motion prompt/i}), {target:{value:"A sunset"}});
  fireEvent.change(screen.getByLabelText("Negative prompt"), {target:{value:"blur"}});
  expect(screen.queryByLabelText("Seed")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"Create"}));
  await waitFor(() => expect(start).toHaveBeenCalledWith("task_motion", expect.objectContaining({
    input:expect.objectContaining({parameters:{negative_prompt:"blur"}}),
  })));
});

it("allows prompt-only PixVerse without displaying file or URL inputs", async () => {
  const start = renderBailianMotion("pixverse/pixverse-v7-t2v", []);
  fireEvent.change(await screen.findByRole("textbox",{name:/motion prompt/i}),{target:{value:"A sunrise"}});
  expect(screen.queryByLabelText("Media URL")).toBeNull();
  expect(screen.queryByLabelText("Input role")).toBeNull();
  fireEvent.change(screen.getByLabelText("Seed"), {target:{value:"0"}});
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion",expect.objectContaining({input:expect.objectContaining({
    prompt:"A sunrise",images:[],media:[],parameters:{seed:0},
  })})));
});

it("accepts a Wan 3 webpage without forcing a prompt or offering a local file", async () => {
  const start = renderBailianMotion("wan3.0-video", ["first_frame","link","file"]);
  fireEvent.change(await screen.findByLabelText("Input role"), {target:{value:"link"}});
  fireEvent.change(screen.getByLabelText("Seed"), {target:{value:"0"}});
  expect(screen.queryByRole("button",{name:"Add file"})).toBeNull();
  fireEvent.change(screen.getByLabelText("Media URL"),{target:{value:"https://example.org/news"}});
  fireEvent.click(screen.getByRole("button",{name:"Add URL"}));
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion",expect.objectContaining({input:expect.objectContaining({
    prompt:"",images:[],media:[{kind:"link",url:"https://example.org/news"}],parameters:{seed:0},
  })})));
});

it("sends the Prime-only 4K settings and enforces MP4", async () => {
  const start = renderBailianMotion("happywan-prime", ["first_frame","reference_video"]);
  fireEvent.change(await screen.findByLabelText("Output format"),{target:{value:"mov"}});
  fireEvent.change(screen.getByLabelText("Resolution"),{target:{value:"4K"}});
  fireEvent.change(screen.getByLabelText("Aspect ratio"),{target:{value:"UHD"}});
  fireEvent.change(screen.getByLabelText("Dynamic range"),{target:{value:"hdr"}});
  fireEvent.change(screen.getByRole("textbox",{name:/motion prompt/i}),{target:{value:"A rising sun"}});
  fireEvent.click(screen.getByRole("button",{name:"Create"}));
  await waitFor(()=>expect(start).toHaveBeenCalledWith("task_motion",expect.objectContaining({input:expect.objectContaining({
    parameters:expect.objectContaining({resolution:"4K",ratio:"UHD",output_format:"mp4",dynamic_range:"hdr"}),
  })})));
});
