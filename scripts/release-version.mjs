// Release versioning, used by .github/workflows/desktop-release.yml.
//
//   node scripts/release-version.mjs next --current 0.4.3 --tags "v0.4.2 v0.4.3" [--bump patch|minor|major]
//                                         [--branch main --default-branch main --run 57]
//     Prints the version of the next release as GITHUB_OUTPUT lines (version=, tag=, prerelease=).
//
//   node scripts/release-version.mjs set 0.4.4
//     Writes that version into every package.json and packages/editor/src/version.ts.
//
// The scheme (semantic versioning, MAJOR.MINOR.PATCH):
//   - The released versions are the tags vX.Y.Z. The next release raises the newest one by a patch
//     (v0.4.3 -> v0.4.4), or by a minor or major step when the workflow is run by hand with that choice
//     (v0.4.3 -> v0.5.0 or v1.0.0).
//   - A version written by hand in the package.json files that is newer than every tag is used as it
//     is: set 0.5.0 there and the next release is v0.5.0, then v0.5.1 and so on.
//   - A push to the experimental branch makes a pre-release of the next version, named after the
//     branch and the run number: 0.4.4-experimental.57. Pre-releases never count as released
//     versions; only apps set to the Experimental edition (Help > Edition) update to them.
//   - The release workflows run only for the default branch and experimental; other branches make
//     no release.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The files that carry the version (a test checks they agree). */
export const VERSION_FILES = [
  "package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  ...["analysis", "apn", "core", "editor", "ft", "io", "sim"].map((p) => `packages/${p}/package.json`),
];
const VERSION_TS = "packages/editor/src/version.ts";
// The desktop build's update channel. electron-builder names the update files after it (latest*.yml or
// experimental*.yml); with the GitHub provider it does not take the channel from the version itself.
const DESKTOP_PACKAGE = "apps/desktop/package.json";

/** The update channel of a version: "experimental" for 0.4.5-experimental.3, otherwise "latest". */
export function channelOf(version) {
  return /^\d+\.\d+\.\d+-experimental(\.|$)/.test(version) ? "experimental" : "latest";
}

const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)$/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** [major, minor, patch] of a release version or tag, or null for anything else (pre-releases too). */
export function parseRelease(s) {
  const m = RELEASE.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compare(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** A branch name as a pre-release identifier: lower case letters, digits and single hyphens. */
export function branchSlug(branch) {
  const s = branch
    .toLowerCase()
    .replace(/^refs\/heads\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return s || "branch";
}

/**
 * The next version.
 * @param {{ current: string, tags: string[], bump?: string, branch?: string, defaultBranch?: string, run?: number | string }} o
 * @returns {{ version: string, tag: string, prerelease: boolean }}
 */
export function nextVersion({ current, tags, bump = "patch", branch, defaultBranch, run }) {
  const cur = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
  if (!cur) throw new Error(`not a version: ${current}`);
  const written = [Number(cur[1]), Number(cur[2]), Number(cur[3])];
  if (!["patch", "minor", "major"].includes(bump)) throw new Error(`unknown bump: ${bump}`);

  const released = tags.map(parseRelease).filter((v) => v !== null).sort(compare);
  const latest = released.at(-1);
  let next;
  if (!latest || compare(written, latest) > 0) next = written;
  else if (bump === "major") next = [latest[0] + 1, 0, 0];
  else if (bump === "minor") next = [latest[0], latest[1] + 1, 0];
  else next = [latest[0], latest[1], latest[2] + 1];

  let version = next.join(".");
  const prerelease = branch !== undefined && defaultBranch !== undefined && branch !== defaultBranch;
  if (prerelease) {
    if (run === undefined || !/^\d+$/.test(String(run))) throw new Error("a pre-release needs the run number");
    version += `-${branchSlug(branch)}.${run}`;
  }
  return { version, tag: `v${version}`, prerelease };
}

/** Writes the version into every package.json and version.ts, and the update channel into the desktop
 * build's publish settings, keeping their formatting. */
export function setVersion(version, root = ROOT) {
  if (!SEMVER.test(version)) throw new Error(`not a version: ${version}`);
  for (const f of VERSION_FILES) {
    const p = path.join(root, f);
    const text = readFileSync(p, "utf8");
    const out = text.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`);
    if (out === text && JSON.parse(text).version !== version) throw new Error(`${f}: no "version" field`);
    writeFileSync(p, out);
  }
  const p = path.join(root, VERSION_TS);
  const text = readFileSync(p, "utf8");
  const out = text.replace(/(APP_VERSION = ")[^"]*(")/, `$1${version}$2`);
  if (!out.includes(`APP_VERSION = "${version}"`)) throw new Error(`${VERSION_TS}: no APP_VERSION`);
  writeFileSync(p, out);
  const d = path.join(root, DESKTOP_PACKAGE);
  const desktop = readFileSync(d, "utf8");
  if (!/"channel"\s*:\s*"[^"]*"/.test(desktop)) throw new Error(`${DESKTOP_PACKAGE}: no publish "channel"`);
  writeFileSync(d, desktop.replace(/("channel"\s*:\s*")[^"]*(")/, `$1${channelOf(version)}$2`));
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([\w-]+)$/.exec(argv[i]);
    if (!m) throw new Error(`unexpected argument: ${argv[i]}`);
    o[m[1]] = argv[++i] ?? "";
  }
  return o;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [cmd, ...rest] = process.argv.slice(2);
    if (cmd === "next") {
      const a = args(rest);
      const current = a.current ?? JSON.parse(readFileSync(path.join(ROOT, "apps/desktop/package.json"), "utf8")).version;
      const r = nextVersion({
        current,
        tags: (a.tags ?? "").split(/\s+/).filter(Boolean),
        bump: a.bump || "patch",
        branch: a.branch || undefined,
        defaultBranch: a["default-branch"] || undefined,
        run: a.run || undefined,
      });
      console.log(`version=${r.version}\ntag=${r.tag}\nprerelease=${r.prerelease}`);
    } else if (cmd === "set" && rest.length === 1) {
      setVersion(rest[0]);
      console.log(`version ${rest[0]} written to ${VERSION_FILES.length + 1} files`);
    } else {
      throw new Error("usage: release-version.mjs next [--current V] [--tags \"v1 v2\"] [--bump patch|minor|major] [--branch B --default-branch D --run N] | set VERSION");
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
