// Types of scripts/release-version.mjs, for the tests.
export declare const VERSION_FILES: string[];
export declare function parseRelease(s: string): [number, number, number] | null;
export declare function compare(a: number[], b: number[]): number;
export declare function branchSlug(branch: string): string;
export declare function nextVersion(o: {
  current: string;
  tags: string[];
  bump?: string;
  branch?: string;
  defaultBranch?: string;
  run?: number | string;
}): { version: string; tag: string; prerelease: boolean };
export declare function setVersion(version: string, root?: string): void;
export declare function channelOf(version: string): "latest" | "experimental";
