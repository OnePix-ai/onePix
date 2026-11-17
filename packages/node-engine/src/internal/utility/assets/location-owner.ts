import type {AssetLocationDependencies} from "@onepix/application";
import type {FileAssetPublicationStore} from "@onepix/persistence";
import type {NativeAssetPackageReader} from "./package-reader.js";
export class AssetLocationOwner implements AssetLocationDependencies {
 constructor(private readonly options:{publications:Pick<FileAssetPublicationStore,"findPublication"|"loadLocation"|"commitLocation">;reader:Pick<NativeAssetPackageReader,"verifyPublication">;authorize:AssetLocationDependencies["authorize"]}){}
 async load(version:Parameters<AssetLocationDependencies["load"]>[0]){return{publication:await this.options.publications.findPublication(version),location:await this.options.publications.loadLocation(version)};}
 authorize:AssetLocationDependencies["authorize"]=(...args)=>this.options.authorize(...args);
 verifyClosure:AssetLocationDependencies["verifyClosure"]=(publication,binding,signal,location)=>this.options.reader.verifyPublication(publication,signal,binding,location);
 commit:AssetLocationDependencies["commit"]=(...args)=>this.options.publications.commitLocation(...args);
}
