import { expect, it } from "vitest";
import { variableFrameRate } from "../src/cli-media.js";

it("uses presentation order, not decode order or audio duration, to check frame cadence",()=>{
  expect(variableFrameRate("1024\n512\n0\n1536\n",4)).toBe(false);
  expect(variableFrameRate("0\n40\n80\n160\n",4)).toBe(true);
  expect(variableFrameRate("0\n33\n67\n",3)).toBeNull();
  expect(variableFrameRate("0\n1\n",90)).toBeNull();
  expect(variableFrameRate("0\n1\nN/A\n",3)).toBeNull();
  expect(variableFrameRate("0\n0\n1\n",3)).toBeNull();
});
