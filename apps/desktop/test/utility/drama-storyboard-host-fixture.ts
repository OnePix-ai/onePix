import {NativeAssetPreparationHost} from "../../../../packages/node-engine/src/internal/utility/assets/preparation-services.js";
import {NativeDramaAssetOwner} from "../../../../packages/node-engine/src/internal/utility/short-drama/asset-owner.js";
import {NativeDramaStoryboardOwner,type NativeDramaStoryboardOptions} from "../../../../packages/node-engine/src/internal/utility/short-drama/storyboard-production.js";
import {dramaMediaHostFixture} from "./drama-media-host-fixture.js";
interface Fixture {f:Awaited<ReturnType<typeof dramaMediaHostFixture>>;options:NativeDramaStoryboardOptions;owner:NativeDramaStoryboardOwner;}
export async function dramaStoryboardHostFixture():Promise<Fixture>{ const f=await dramaMediaHostFixture(),options:NativeDramaStoryboardOptions={...f.options,images:f.f.f.imageAssets,preparedAssets:new NativeDramaAssetOwner({...f.options,assets:new NativeAssetPreparationHost(f.f.f.hostOptions,f.f.f.lease as never)}),dialogue:f.owner,canvas:f.f.f.hostOptions.canvas};return{f,options,owner:new NativeDramaStoryboardOwner(options)};}
