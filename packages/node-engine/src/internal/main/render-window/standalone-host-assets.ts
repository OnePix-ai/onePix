import {createFileRenderHost} from "./host-assets.js";
import type {RenderHostPath,RenderHostPort} from "../protocols/index.js";

export const standaloneRenderOrigin="https://onepix-render.invalid";

/** Trusted application shell adaptation; template/provider bytes never enter here. */
export function createStandaloneFileRenderHost(root:string):RenderHostPort {
 const files=createFileRenderHost(root);
 return Object.freeze({async read(path:RenderHostPath){
  const original=await files.read(path);
  if(path!=="index.html")return original;
  const html=new TextDecoder("utf-8",{fatal:true}).decode(original.bytes);
  const electronOrigin="onepix-render://host",script=`script-src ${electronOrigin}/host.js;`,base=`<base href="${electronOrigin}/"`;
  if(html.split(script).length!==2||html.split(base).length!==2||html.split(electronOrigin).length!==3)throw Error("render_standalone_shell_mismatch");
  return {...original,bytes:new TextEncoder().encode(html.replace(script,`script-src ${standaloneRenderOrigin}/host.js;`).replace(base,`<base href="${standaloneRenderOrigin}/"`))};
 }});
}
