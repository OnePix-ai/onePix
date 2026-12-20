// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VideoPlayer, type CapturedVideoFrame } from "../../src/renderer/src/features/media/VideoPlayer.js";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";

let nextFrame: VideoFrameRequestCallback | undefined;
let finishImage: BlobCallback | undefined;
const draw = vi.fn();
const stamp = vi.fn();
beforeEach(() => {
  Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", {configurable:true, value:vi.fn((callback:VideoFrameRequestCallback) => { nextFrame=callback; return 1; })});
  Object.defineProperty(HTMLVideoElement.prototype, "cancelVideoFrameCallback", {configurable:true, value:vi.fn()});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({drawImage:draw,fillRect:vi.fn(),fillText:stamp} as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback=>{finishImage=callback;});
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); draw.mockClear(); nextFrame=undefined; finishImage=undefined;
  Reflect.deleteProperty(HTMLVideoElement.prototype,"requestVideoFrameCallback");
  Reflect.deleteProperty(HTMLVideoElement.prototype,"cancelVideoFrameCallback");
});
function ready(): HTMLVideoElement {
  const video=screen.getByLabelText("Footage") as HTMLVideoElement;
  for (const [k,v] of Object.entries({videoWidth:1920,videoHeight:1080,duration:12,readyState:2})) Object.defineProperty(video,k,{configurable:true,value:v});
  fireEvent.loadedData(video); return video;
}
function presented(time:number):void {
  act(()=>nextFrame?.(0,{mediaTime:time,width:1920,height:1080,presentedFrames:503} as VideoFrameCallbackMetadata));
}

it("previews a seam on the original master and releases the stop point after manual seeking",()=>{
 render(<VideoPlayer src="onepix-media://preview/master" label="Footage" seams={[{from:"S1",to:"S2",start_seconds:3,end_seconds:7,frame:120}]}/>);
 const video=ready(),pause=vi.spyOn(video,"pause").mockImplementation(()=>{}),play=vi.spyOn(video,"play").mockResolvedValue();
 const select=screen.getByRole("combobox",{name:"Preview a cut"});
 fireEvent.change(select,{target:{value:"0"}});
 expect(video.currentTime).toBe(3);expect(play).toHaveBeenCalledOnce();
 video.currentTime=7;fireEvent.timeUpdate(video);expect(pause).toHaveBeenCalledOnce();
 fireEvent.change(select,{target:{value:"0"}});
 fireEvent.change(screen.getByRole("slider",{name:"Seek"}),{target:{value:"9"}});
 fireEvent.timeUpdate(video);expect(pause).toHaveBeenCalledOnce();
});

it("localizes the player controls and applies changes to the same video", async()=>{
  const save=vi.fn(); const settings={get:async()=>({ui_language:"zh-CN"}),update:async()=>({})};
  render(<LocaleProvider settings={settings}><VideoPlayer src="onepix-media://preview/clip" label="Footage" onDownload={save}/></LocaleProvider>);
  const video=ready(); expect(video.controls).toBe(false);
  const play=vi.spyOn(video,"play").mockImplementation(async()=>{fireEvent.play(video);});
  await screen.findByRole("button",{name:"播放"}); fireEvent.click(screen.getByRole("button",{name:"播放"})); expect(play).toHaveBeenCalledOnce();
  expect(screen.getByRole("button",{name:"暂停"})).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"静音"})); expect(video.muted).toBe(true);
  fireEvent.change(screen.getByRole("slider",{name:"播放进度"}),{target:{value:"2.375"}}); expect(video.currentTime).toBe(2.375);
  fireEvent.change(screen.getByRole("combobox",{name:"播放速度"}),{target:{value:"1.5"}}); expect(video.playbackRate).toBe(1.5);
  expect(screen.getByRole("button",{name:"全屏"})).toBeTruthy(); fireEvent.click(screen.getByRole("button",{name:"下载视频"}));expect(save).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button",{name:"截图反馈"})).toBeNull();expect(video.getAttribute("crossorigin")).toBeNull();
});

it("copies a timestamped screenshot from owned playback with no conversation attached",async()=>{
  const copyVideoScreenshot=vi.fn(async()=>{});
  const global=Object.getOwnPropertyDescriptor(window,"onePix");
  Object.defineProperty(window,"onePix",{configurable:true,value:{app:{copyVideoScreenshot}}});
  try {
    render(<VideoPlayer label="Footage" src="onepix-media://history_media_fixture/video.mp4"/>);
    const camera=screen.getByRole("button",{name:"Copy video screenshot"});
    expect((camera as HTMLButtonElement).disabled).toBe(true);
    const video=ready();
    expect(video.getAttribute("crossorigin")).toBe("anonymous");
    presented(2.375);
    fireEvent.click(camera);
    expect(stamp.mock.calls.at(-1)?.[0]).toContain("00:02.375");
    await act(async()=>finishImage?.(new Blob(["png"],{type:"image/png"})));
    await waitFor(()=>expect(copyVideoScreenshot).toHaveBeenCalledWith("cG5n"));
    expect(await screen.findByText("Screenshot copied. Paste it into a conversation.")).toBeTruthy();
  } finally {
    if(global)Object.defineProperty(window,"onePix",global);
    else Reflect.deleteProperty(window,"onePix");
  }
});

it("captures the presented pixels and their media timestamp with rational zero-based frame numbering",async()=>{
  const captured=vi.fn<(frame:CapturedVideoFrame)=>void>();
  render(<VideoPlayer label="Footage" src="onepix-media://preview/clip" fps={{numerator:30000,denominator:1001}} onCapture={captured}/>);
  const video=ready(); expect(video.getAttribute("crossorigin")).toBe("anonymous"); video.currentTime=2.08; presented(2.002);
  fireEvent.click(screen.getByRole("button",{name:"Capture frame for feedback"})); expect(draw).toHaveBeenCalledWith(video,0,0);
  expect(stamp.mock.calls.at(-1)?.[0]).toContain("00:02.002");
  const png=new Blob(["pixel"],{type:"image/png"}); await act(async()=>finishImage?.(png));
  expect(captured).toHaveBeenCalledWith(expect.objectContaining({blob:png,width:1920,height:1080,timestampMs:2002,frameIndex:60,fps:{numerator:30000,denominator:1001}}));
});

it("keeps the timestamp without inventing an fps, a frame index or a stale frame following a seek",async()=>{
  const captured=vi.fn<(frame:CapturedVideoFrame)=>void>();
  render(<VideoPlayer label="Footage" src="onepix-media://preview/first" onCapture={captured}/>);const video=ready();presented(.4);
  video.currentTime=4.321; fireEvent.seeking(video); fireEvent.seeked(video); presented(4.3);
  fireEvent.click(screen.getByRole("button",{name:"Capture frame for feedback"}));await act(async()=>finishImage?.(new Blob(["ok"],{type:"image/png"})));
  const frame=captured.mock.calls[0]![0];expect(frame.timestampMs).toBe(4300);expect(frame).not.toHaveProperty("fps");expect(frame).not.toHaveProperty("frameIndex");
});

it("does not send an old source's frame when the video changes during PNG encoding",async()=>{
  const captured=vi.fn(); const {rerender}=render(<VideoPlayer label="Footage" src="onepix-media://preview/first" onCapture={captured}/>);
  ready();presented(.25);fireEvent.click(screen.getByRole("button",{name:"Capture frame for feedback"}));
  rerender(<VideoPlayer label="Footage" src="onepix-media://preview/second" onCapture={captured}/>);
  await act(async()=>finishImage?.(new Blob(["old"],{type:"image/png"}))); expect(captured).not.toHaveBeenCalled();
});

it("reports capture and download failures through localized status",async()=>{
  const fail=vi.fn(async()=>{throw new Error("internal details");});
  render(<VideoPlayer label="Footage" src="onepix-media://preview/clip" onCapture={fail} onDownload={fail}/>);
  ready();presented(0);fireEvent.click(screen.getByRole("button",{name:"Capture frame for feedback"}));await act(async()=>finishImage?.(null));
  expect(await screen.findByText("Could not capture this frame.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Download video"}));await waitFor(()=>expect(screen.getByText("Could not download the video.")).toBeTruthy());
});
