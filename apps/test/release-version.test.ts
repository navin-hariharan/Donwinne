// The release versioning of .github/workflows/desktop-release.yml (scripts/release-version.mjs).
import { describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { VERSION_FILES, branchSlug, channelOf, nextVersion, parseRelease, setVersion } from "../../scripts/release-version.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts/release-version.mjs");

describe("next version", () => {
  const tags = ["v0.4.0", "v0.4.1", "v0.4.2", "v0.4.3"];

  it("raises the newest released tag by a patch on the default branch", () => {
    expect(nextVersion({ current: "0.4.3", tags, branch: "main", defaultBranch: "main", run: 9 })).toEqual({ version: "0.4.4", tag: "v0.4.4", prerelease: false });
    // The package.json version can lag behind the tags: nothing is committed back.
    expect(nextVersion({ current: "0.4.3", tags: [...tags, "v0.4.4", "v0.4.5"] }).version).toBe("0.4.6");
  });

  it("compares versions as numbers, whatever the order of the tags", () => {
    expect(nextVersion({ current: "0.4.0", tags: ["v0.4.10", "v0.4.9", "v0.10.0", "v0.9.99"] }).version).toBe("0.10.1");
  });

  it("raises the minor or major part on request", () => {
    expect(nextVersion({ current: "0.4.3", tags, bump: "minor" }).version).toBe("0.5.0");
    expect(nextVersion({ current: "0.4.3", tags, bump: "major" }).version).toBe("1.0.0");
    expect(() => nextVersion({ current: "0.4.3", tags, bump: "huge" })).toThrow(/unknown bump/);
  });

  it("uses a version set by hand when it is newer than every tag", () => {
    expect(nextVersion({ current: "0.5.0", tags }).version).toBe("0.5.0");
    expect(nextVersion({ current: "1.0.0", tags, bump: "minor" }).version).toBe("1.0.0");
    expect(nextVersion({ current: "0.4.2", tags }).version).toBe("0.4.4");
    expect(nextVersion({ current: "0.4.3", tags: [] }).version).toBe("0.4.3");
  });

  it("ignores pre-release and other tags when looking for the newest release", () => {
    const mixed = [...tags, "v0.9.0-feature.3", "v1.0.0-rc.1", "nightly", "release-2", "v2", "v0.4.x"];
    expect(nextVersion({ current: "0.4.3", tags: mixed }).version).toBe("0.4.4");
    expect(parseRelease("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseRelease("v1.2.3-beta.1")).toBeNull();
  });

  it("makes a pre-release on other branches, named after the branch and the run", () => {
    const r = nextVersion({ current: "0.4.3", tags, branch: "feature/Better Layout", defaultBranch: "main", run: 57 });
    expect(r).toEqual({ version: "0.4.4-feature-better-layout.57", tag: "v0.4.4-feature-better-layout.57", prerelease: true });
    expect(() => nextVersion({ current: "0.4.3", tags, branch: "dev", defaultBranch: "main" })).toThrow(/run number/);
  });

  it("turns any branch name into a valid pre-release identifier", () => {
    for (const b of ["dependabot/npm_and_yarn/vite-6.0.1", "UPPER", "--x--", "日本語", "a".repeat(80), "fix/#12: crash!"]) {
      const s = branchSlug(b);
      expect(s, b).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(s.length).toBeLessThanOrEqual(30);
    }
    expect(branchSlug("日本語")).toBe("branch");
    expect(branchSlug("refs/heads/dev")).toBe("dev");
  });
});

describe("command line", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  it("prints the version as GitHub step outputs", () => {
    const r = run("next", "--current", "0.4.3", "--tags", "v0.4.2 v0.4.3", "--branch", "main", "--default-branch", "main", "--run", "4");
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split("\n")).toEqual(["version=0.4.4", "tag=v0.4.4", "prerelease=false"]);
    const pre = run("next", "--current", "0.4.3", "--tags", "", "--bump", "", "--branch", "dev", "--default-branch", "main", "--run", "8");
    expect(pre.stdout).toContain("version=0.4.3-dev.8");
    expect(pre.stdout).toContain("prerelease=true");
  });

  it("fails clearly on bad input", () => {
    expect(run("next", "--current", "x").status).toBe(1);
    expect(run("set", "not-a-version").status).toBe(1);
    expect(run("frobnicate").stderr).toMatch(/usage/);
  });
});

describe("setting the version", () => {
  it("writes it into every package.json and the About box, changing nothing else", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "pns-version-"));
    try {
      const files = [...VERSION_FILES, "packages/editor/src/version.ts"];
      for (const f of files) cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
      setVersion("0.4.4-my-branch.57", dir);
      for (const f of VERSION_FILES) {
        const before = readFileSync(path.join(ROOT, f), "utf8");
        const after = readFileSync(path.join(dir, f), "utf8");
        expect(JSON.parse(after).version, f).toBe("0.4.4-my-branch.57");
        // Same layout and line endings; only the version changed.
        expect(after.replace(/"version": "[^"]*"/, "")).toBe(before.replace(/"version": "[^"]*"/, ""));
      }
      expect(readFileSync(path.join(dir, "packages/editor/src/version.ts"), "utf8")).toContain('APP_VERSION = "0.4.4-my-branch.57"');
      expect(() => setVersion("1.2", dir)).toThrow(/not a version/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sets the desktop update channel from the version, so experimental builds write experimental*.yml", () => {
    expect(channelOf("0.4.5")).toBe("latest");
    expect(channelOf("0.4.5-my-branch.3")).toBe("latest");
    expect(channelOf("0.4.5-experimental.12")).toBe("experimental");
    const dir = mkdtempSync(path.join(tmpdir(), "pns-version-"));
    try {
      const files = [...VERSION_FILES, "packages/editor/src/version.ts"];
      for (const f of files) cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
      const desktop = (v: string) => {
        setVersion(v, dir);
        return JSON.parse(readFileSync(path.join(dir, "apps/desktop/package.json"), "utf8")).build.publish[0].channel;
      };
      expect(desktop("0.4.5-experimental.12")).toBe("experimental");
      expect(desktop("0.4.6")).toBe("latest");
      // The repository itself stays on the regular channel.
      expect(JSON.parse(readFileSync(path.join(ROOT, "apps/desktop/package.json"), "utf8")).build.publish[0].channel).toBe("latest");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
