import { expect,it } from "vitest";
import { videoSourceFileLimit } from "../src/internal/main/project-file-service.js";
it("permits large local cut sources without enabling any provider upload policy",()=>{
  for(const name of ["公园开场.mp4","take.mov","field.wav","new.m4a","track.mp3"])
    expect(videoSourceFileLimit(name,"compose")).toBe((/\.(mov|mp4)$/u.test(name)?128:64)*1024*1024);
  expect(videoSourceFileLimit("frame.jpg","compose")).toBeUndefined();
  expect(videoSourceFileLimit("title.html","compose")).toBeUndefined();
});
