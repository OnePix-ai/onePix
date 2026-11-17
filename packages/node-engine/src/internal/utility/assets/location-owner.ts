import type {AssetLocationDependencies} from "@onepix/application";
import type {FileAssetPublicationStore} from "@onepix/persistence";
import type {NativeAssetPackageReader} from "./package-reader.js";
export class AssetLocationOwner implements AssetLocationDependencies {
 constructor(private readonly options:{publications:Pick<FileAssetPublicationStore,"findPublication">;reader:Pick<NativeAssetPackageReader,"verifyPublication">;authorize:AssetLocationDependencies["authorize"]}){}
 load:AssetLocationDependencies["load"]=version=>this.options.publications.findPublication(version);
 authorize:AssetLocationDependencies["authorize"]=(...args)=>this.options.authorize(...args);
 verifyClosure:AssetLocationDependencies["verifyClosure"]=(publication,binding,signal)=>this.options.reader.verifyPublication(publication,signal,binding);
}
