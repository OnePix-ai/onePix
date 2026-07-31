export declare function requireVerifiedDirectory(path: string, label: string): Promise<string>;
export declare function resolveVerifiedDirectory(root: string, path: string, label: string): Promise<string>;
export declare function readVerifiedFile(root: string, path: string, label: string): Promise<Buffer>;
export declare function verifiedFilesBelow(root: string, prefix?: string): Promise<string[]>;
