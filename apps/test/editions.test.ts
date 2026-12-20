// The Production and Experimental editions (Help > Edition): which net classes each offers, and where
// the desktop app takes its updates from. The update choice is checked with electron-updater's own
// GitHub provider, fed a releases feed with production releases and experimental pre-releases.
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NetClass } from "@pns/core";
import { PRODUCTION_CLASSES, classInEdition, defaultEdition } from "../../packages/editor/src/edition";
import { isExperimentalVersion, updaterOptions, type Edition } from "../desktop/src/channel";
import { nextVersion } from "../../scripts/release-version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// electron-updater is a dependency of the desktop app; its GitHub provider needs no Electron.
const requireDesktop = createRequire(path.join(ROOT, "apps/desktop/package.json"));
const { GitHubProvider } = requireDesktop("electron-updater/out/providers/GitHubProvider") as {
  GitHubProvider: new (o: object, updater: object, runtime: object) => { getLatestVersion(): Promise<{ version: string; tag: string }> };
};
const semver = requireDesktop("semver") as { gt(a: string, b: string): boolean; lt(a: string, b: string): boolean; eq(a: string, b: string): boolean; prerelease(v: string): string[] | null };

describe("net classes per edition", () => {
  it("Production offers the Petri net and time-and-rates classes, Experimental everything", () => {
    expect([...PRODUCTION_CLASSES].sort()).toEqual(["coloured", "continuous", "hybrid", "pt", "stochastic", "timed", "xpt"]);
    const hidden: NetClass[] = ["colouredStochastic", "fuzzyHybrid", "apn", "tapn", "modulo", "music", "freestyle", "faultTree", "extendedFaultTree"];
    for (const c of hidden) {
      expect(classInEdition(c, "production"), c).toBe(false);
      expect(classInEdition(c, "experimental"), c).toBe(true);
    }
  });

  it("experimental builds start in the Experimental edition, the others in Production", () => {
    expect(defaultEdition("0.4.3")).toBe("production");
    expect(defaultEdition("0.4.6-experimental.12")).toBe("experimental");
    expect(defaultEdition("0.4.6-experimentalish.1")).toBe("production");
  });
});

describe("release versions per branch", () => {
  const tags = ["v0.4.3", "v0.4.4", "v0.4.5-experimental.9"];
  it("main makes production versions, experimental makes experimental pre-releases", () => {
    const prod = nextVersion({ current: "0.4.3", tags, branch: "main", defaultBranch: "main", run: 10 });
    const exp = nextVersion({ current: "0.4.3", tags, branch: "experimental", defaultBranch: "main", run: 11 });
    expect(prod).toMatchObject({ version: "0.4.5", prerelease: false });
    expect(exp).toMatchObject({ version: "0.4.5-experimental.11", prerelease: true });
    // electron-builder names the update files after the first pre-release identifier: experimental*.yml.
    expect(semver.prerelease(exp.version)?.[0]).toBe("experimental");
    expect(isExperimentalVersion(exp.version)).toBe(true);
    expect(isExperimentalVersion(prod.version)).toBe(false);
  });
});

// ---- updates, with electron-updater's GitHub provider ---------------------------------------------

/** A releases feed, newest first, as github.com/<owner>/<repo>/releases.atom serves it. */
function feed(tags: string[]): string {
  const entries = tags.map((t) => `<entry><id>tag:github.com,2008:Repository/1/${t}</id><link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/${t}"/><title>${t}</title><content>notes</content></entry>`);
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entries.join("")}</feed>`;
}

/** The version the app would update to, or null: electron-updater's provider plus AppUpdater's rule. */
async function updateFor(edition: Edition, installed: string, releases: { tag: string; prerelease: boolean }[]): Promise<string | null> {
  const o = updaterOptions(edition, installed);
  const latestRelease = releases.find((r) => !r.prerelease)!;
  const files = new Map<string, string>();
  for (const r of releases) {
    const v = r.tag.slice(1);
    const channel = r.prerelease ? "experimental" : "latest";
    files.set(`/o/r/releases/download/${r.tag}/${channel}-linux.yml`, `version: ${v}\nfiles:\n  - url: donwinne-${v}-linux-x86_64.AppImage\n    sha512: x\n    size: 1\npath: donwinne-${v}-linux-x86_64.AppImage\nsha512: x\nreleaseDate: '2026-12-20T00:00:00.000Z'\n`);
  }
  const executor = {
    request: async (opts: { path?: string; pathname?: string }) => {
      const p = String(opts.path ?? opts.pathname);
      if (p.endsWith("/releases.atom")) return feed(releases.map((r) => r.tag));
      if (p.endsWith("/releases/latest")) return JSON.stringify({ tag_name: latestRelease.tag });
      const f = files.get(p);
      if (f === undefined) throw Object.assign(new Error(`404 ${p}`), { statusCode: 404 });
      return f;
    },
  };
  const updater = { allowPrerelease: o.allowPrerelease, channel: o.channel, currentVersion: installed, fullChangelog: false };
  const provider = new GitHubProvider({ provider: "github", owner: "o", repo: "r" }, updater, { executor, platform: "linux", isUseMultipleRangeRequest: false });
  const info = await provider.getLatestVersion();
  // AppUpdater.isUpdateAvailable: newer, or older when downgrades are allowed.
  if (semver.eq(info.version, installed)) return null;
  if (semver.gt(info.version, installed) || (o.allowDowngrade && semver.lt(info.version, installed))) return info.version;
  return null;
}

describe("updates follow the edition", () => {
  // Newest first, as in the feed: production and experimental builds interleaved.
  const releases = [
    { tag: "v0.4.7-experimental.21", prerelease: true },
    { tag: "v0.4.6", prerelease: false },
    { tag: "v0.4.6-experimental.18", prerelease: true },
    { tag: "v0.4.5", prerelease: false },
  ];

  it("Production updates to the newest production release only", async () => {
    expect(await updateFor("production", "0.4.5", releases)).toBe("0.4.6");
    expect(await updateFor("production", "0.4.6", releases)).toBeNull();
  });

  it("Experimental updates to the newest experimental build only", async () => {
    expect(await updateFor("experimental", "0.4.6-experimental.18", releases)).toBe("0.4.7-experimental.21");
    expect(await updateFor("experimental", "0.4.7-experimental.21", releases)).toBeNull();
  });

  it("switching edition moves to the newest build of the chosen one, even with a lower version", async () => {
    // Production app switched to Experimental.
    expect(await updateFor("experimental", "0.4.6", releases)).toBe("0.4.7-experimental.21");
    // Experimental app switched back to Production: 0.4.6 is below 0.4.7-experimental.21.
    expect(await updateFor("production", "0.4.7-experimental.21", releases)).toBe("0.4.6");
  });

  it("within an edition nothing goes down", () => {
    expect(updaterOptions("production", "0.4.6").allowDowngrade).toBe(false);
    expect(updaterOptions("experimental", "0.4.6-experimental.2").allowDowngrade).toBe(false);
    expect(updaterOptions("experimental", "0.4.6")).toEqual({ channel: "experimental", allowPrerelease: true, allowDowngrade: true });
    expect(updaterOptions("production", "0.4.6-experimental.2")).toEqual({ channel: "latest", allowPrerelease: false, allowDowngrade: true });
  });
});
