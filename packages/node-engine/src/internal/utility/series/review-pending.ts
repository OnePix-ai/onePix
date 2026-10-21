import type {ResourceRef} from "@onepix/domain";
export class NativeSeriesReviewPending extends Error {readonly journal:ResourceRef;constructor(journal:ResourceRef){super("Original series child awaits stage review");this.name="NativeSeriesReviewPending";this.journal=journal;}}
