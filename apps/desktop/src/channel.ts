// Update channels of the two editions (Help > Edition), kept free of Electron so tests can load it.
//
// Production follows the production releases of main (latest*.yml in the newest regular release).
// Experimental follows the experimental pre-releases of the experimental branch (versions like
// 0.4.6-experimental.12, with experimental*.yml).

export type Edition = "production" | "experimental";

/** Builds of the experimental branch carry versions like 0.4.6-experimental.12. */
export function isExperimentalVersion(version: string): boolean {
  return /-experimental(\.|$)/.test(version);
}

/**
 * How electron-updater is set up for an edition, given the installed version. Within an edition
 * updates only go up; across editions (an experimental build in Production, or the other way round)
 * the newest build of the chosen edition is taken even if its version is lower.
 */
export function updaterOptions(edition: Edition, installedVersion: string): { channel: string; allowPrerelease: boolean; allowDowngrade: boolean } {
  const experimental = edition === "experimental";
  return { channel: experimental ? "experimental" : "latest", allowPrerelease: experimental, allowDowngrade: experimental !== isExperimentalVersion(installedVersion) };
}
