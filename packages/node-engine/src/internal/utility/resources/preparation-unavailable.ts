import {ResourceOwnerError} from "@onepix/application";

/** An authenticated local preparation result is unavailable; it conveys no execution authority. */
export class CreationResourcePreparationUnavailable extends ResourceOwnerError {
  constructor(message:string){super("dependency_conflict",message);}
}
