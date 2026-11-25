import {NativeAssetPreparationHost} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-services.js";
import {NativeDramaAssetOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/asset-owner.js";
import {NativeDramaStoryboardOwner,type NativeDramaStoryboardOptions} from "../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-production.js";
import {dramaMediaHostFixture} from "./drama-media-host-fixture.js";
import {NativeProductionStyleOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/style-owner.js";
import { artifactRefSchema } from "@onepix/domain";
import { PNG } from "pngjs";
interface Fixture {f:Awaited<ReturnType<typeof dramaMediaHostFixture>>;options:NativeDramaStoryboardOptions;owner:NativeDramaStoryboardOwner;}
export async function dramaStoryboardHostFixture():Promise<Fixture>{ const f=await dramaMediaHostFixture(),options:NativeDramaStoryboardOptions={...f.options,styles:new NativeProductionStyleOwner({originalAdmission:f.options.originalAdmission,styles:{readRevision:async()=>{throw Error("No style source is selected in this fixture");}},neutral:async()=>{throw Error("No neutral style fallback is selected in this fixture");}}),images:f.f.f.imageAssets,preparedAssets:new NativeDramaAssetOwner({...f.options,assets:new NativeAssetPreparationHost(f.f.f.hostOptions,f.f.f.lease as never)}),dialogue:f.owner,canvas:f.f.f.hostOptions.canvas};return{f,options,owner:new NativeDramaStoryboardOwner(options)};}

export async function generateContactSheetFixture(options: NativeDramaStoryboardOptions, request: Parameters<NativeDramaStoryboardOptions["images"]["generateImage"]>[0]) {
  const image = new PNG({ width: request.width, height: request.height });
  const cellWidth = image.width / 5, cellHeight = image.height / 3;
  const columns = new Set([1, 2, 3, 4].map(column => Math.round(cellWidth * column)));
  const rows = new Set([1, 2].map(row => Math.round(cellHeight * row)));
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const gutter = columns.has(x) || rows.has(y);
      const across = (x % cellWidth) / cellWidth, down = (y % cellHeight) / cellHeight;
      image.data.set(gutter ? [250, 250, 250, 255] : [30 + Math.floor(across * 150), 55 + Math.floor(across * 90), 50 + Math.floor(down * 145), 255], (y * image.width + x) * 4);
    }
  }
  const bytes = PNG.sync.write(image);
  const row = await options.artifacts.put({ task_id: request.task_id, path: "provider/contact-sheet.png", kind: "image", bytes });
  const artifact = artifactRefSchema.parse({ schema_version: 1, id: `art_${"g".repeat(26)}`, task_id: request.task_id, kind: "image", digest: row.sha256 });
  options.manifest.bind(artifact, row);
  return { artifact, path: row.path, size: bytes.length };
}
