// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { VoiceInput, voiceWave } from "../../src/renderer/src/features/tasks/VoiceInput.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount() {
  const request = vi.fn(async (_: {action: string}) => ({status:"ready",text:" 本地草稿 "}));
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({getTracks:()=>[{stop}]}));
  vi.stubGlobal("onePix",{settings:{voiceInput:request}});
  vi.stubGlobal("navigator",{mediaDevices:{getUserMedia}});
  const append = vi.fn(), busy = vi.fn();
  const {unmount} = render(<VoiceInput append={append} onBusy={busy}/>);
  return {append,busy,request,stop,getUserMedia,unmount};
}
const clickMic = () => fireEvent.click(screen.getByRole("button",{name:"Voice input"}));

it("asks before installing and waits for a fresh click before opening the mic",async()=>{
  const {request,getUserMedia,busy}=mount();
  request.mockResolvedValueOnce({status:"unprepared",text:""});
  clickMic();
  const download=await screen.findByRole("button",{name:"Download"});
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce({status:"preparing",text:""});
  vi.useFakeTimers();
  await act(async()=>{fireEvent.click(download);});
  await act(async()=>{await vi.advanceTimersByTimeAsync(700);});
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole("status").textContent).toContain("ready");
});
it("releases tracks and appends the local transcript once",async()=>{
  const {append,stop,request,busy}=mount();
  vi.stubGlobal("MediaRecorder",class {
    state="inactive";
    onstop?:()=>void;
    start(){this.state="recording";}
    stop(){this.state="inactive"; this.onstop?.();}
  });
  vi.stubGlobal("OfflineAudioContext",class {
    async decodeAudioData(){return {length:2,numberOfChannels:1,getChannelData:()=>new Float32Array([1,-1])};}
  });
  clickMic();
  fireEvent.click(await screen.findByRole("button",{name:"Stop recording and transcribe"}));
  await waitFor(()=>expect(append).toHaveBeenCalledWith("本地草稿"));
  expect(request).toHaveBeenLastCalledWith({action:"transcribe",audio:voiceWave(new Float32Array([1,-1]))});
  expect(append).toHaveBeenCalledOnce();
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(stop).toHaveBeenCalled();
});
it("discards a late microphone response after switching tasks",async()=>{
  const {stop,append,getUserMedia,unmount}=mount();
  const deferred=Promise.withResolvers<{getTracks:()=>{stop:typeof stop}[]}>();
  getUserMedia.mockReturnValueOnce(deferred.promise);
  clickMic();
  await waitFor(()=>expect(getUserMedia).toHaveBeenCalledOnce());
  unmount();
  await act(async()=>{deferred.resolve({getTracks:()=>[{stop}]});});
  expect(stop).toHaveBeenCalledOnce();
  expect(append).not.toHaveBeenCalled();
});
it("keeps media requests audio-only and leaves the draft alone when denied",async()=>{
  const {getUserMedia,append,busy}=mount();
  getUserMedia.mockRejectedValueOnce(new Error());
  clickMic();
  await screen.findByText(/Microphone unavailable/);
  expect(getUserMedia).toHaveBeenCalledWith({audio:{channelCount:1},video:false});
  expect(append).not.toHaveBeenCalled();
  expect(busy).toHaveBeenLastCalledWith(false);
});
