// Deployment configuration of the web app (PWA, Docker/nginx) and the desktop app (Electron,
// electron-builder, release workflow). These checks read the files as shipped and catch the
// mistakes that only show up on one platform or after installation: a missing or wrongly sized
// icon, an absolute path that breaks file:// loading in the desktop app, a service worker that
// is cached by the server, an IPC channel one side no longer handles, an insecure window,
// versions that differ between packages, or a release job that calls a script that is gone.
// The built app itself is exercised by scripts/deploy-smoke.mjs (`pnpm test:deploy`).
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const json = (p: string) => JSON.parse(read(p));
const exists = (p: string) => existsSync(path.join(ROOT, p));

/** Width and height of a PNG, from its IHDR chunk. */
function pngSize(p: string): [number, number] {
  const b = readFileSync(path.join(ROOT, p));
  expect(b.subarray(1, 4).toString("latin1"), `${p} is a PNG`).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe("PWA: manifest, icons and page head", () => {
  const manifest = json("apps/web/public/manifest.webmanifest");
  const html = read("apps/web/index.html");

  it("has the fields browsers need to install the app", () => {
    for (const k of ["name", "short_name", "start_url", "scope", "display", "icons", "background_color", "theme_color"]) expect(manifest[k], k).toBeTruthy();
    expect(["standalone", "fullscreen", "minimal-ui"]).toContain(manifest.display);
  });

  it("uses relative URLs, so the app works under any path (GitHub Pages, a sub-folder, nginx root)", () => {
    for (const k of ["id", "start_url", "scope"]) expect(manifest[k], k).toMatch(/^\.\//);
    for (const icon of manifest.icons) expect(icon.src, icon.src).not.toMatch(/^\/|^https?:/);
  });

  it("lists icons that exist with the sizes it claims, including 192, 512 and maskable ones", () => {
    for (const icon of manifest.icons) {
      const file = `apps/web/public/${icon.src}`;
      expect(exists(file), file).toBe(true);
      if (icon.type === "image/png") {
        const [w, h] = pngSize(file);
        expect(`${w}x${h}`, file).toBe(icon.sizes);
      }
    }
    const png = manifest.icons.filter((i: { type: string }) => i.type === "image/png");
    expect(png.some((i: { sizes: string; purpose: string }) => i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(png.some((i: { sizes: string; purpose: string }) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(png.some((i: { purpose: string }) => i.purpose === "maskable")).toBe(true);
  });

  it("links the manifest, favicon and Apple touch icon with relative paths that exist", () => {
    const links = [...html.matchAll(/<link [^>]*href="([^"]+)"/g)].map((m) => m[1]);
    expect(links).toContain("./manifest.webmanifest");
    for (const href of links) {
      expect(href, href).toMatch(/^\.\//);
      expect(exists(`apps/web/public/${href.slice(2)}`), href).toBe(true);
    }
    const [w, h] = pngSize("apps/web/public/icons/apple-touch-icon.png");
    expect(w).toBe(h);
    expect(w).toBeGreaterThanOrEqual(180);
  });

  it("has a Content-Security-Policy that allows the service worker and the manifest, and nothing remote", () => {
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1];
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
    expect(csp).not.toMatch(/https?:|\*/);
  });

  it("uses a relative base, so the desktop app can load the build from file://", () => {
    const vite = read("apps/web/vite.config.ts");
    expect(vite).toMatch(/base:\s*"\.\/"/);
  });
});

describe("PWA: service worker", () => {
  const sw = read("apps/web/public/sw.js");
  const vite = read("apps/web/vite.config.ts");
  const register = read("apps/web/src/registerServiceWorker.ts");

  it("has the placeholders the build fills in with the version and the precache list", () => {
    expect(sw).toContain('"__SW_VERSION__"');
    expect(sw).toContain("/*__SW_PRECACHE__*/ []");
    expect(vite).toContain(`.replace('"__SW_VERSION__"'`);
    expect(vite).toContain(`.replace("/*__SW_PRECACHE__*/ []"`);
  });

  it("resolves its files against its own scope, never the site root", () => {
    expect(sw).toMatch(/new URL\(p, self\.registration\.scope\)/);
    expect(sw).not.toMatch(/["'`]\/(assets|index\.html)/);
  });

  it("removes old caches on activation and only handles same-origin GET requests", () => {
    expect(sw).toMatch(/caches\.delete/);
    expect(sw).toMatch(/request\.method !== "GET"/);
    expect(sw).toMatch(/url\.origin !== self\.location\.origin/);
  });

  it("is registered relative to the page, only over http(s), and never in the desktop app", () => {
    expect(register).toContain('register("./sw.js")');
    expect(register).toMatch(/https\?:/);
    expect(register).toContain("window.pnsDesktop");
  });
});

describe("Docker and nginx", () => {
  const nginx = read("docker/nginx.conf");
  const docker = read("Dockerfile");

  it("serves the service worker, the page and the manifest without long-term caching", () => {
    // Only /assets/ (hashed file names) is cached for a year; sw.js, index.html and the manifest
    // fall under "location /" with no-cache, so an update reaches users.
    const assets = /location \/assets\/ \{([\s\S]*?)\n {2}\}/.exec(nginx)![1];
    const rest = /location \/ \{([\s\S]*?)\n {2}\}/.exec(nginx)![1];
    expect(assets).toContain("immutable");
    expect(rest).toContain('Cache-Control "no-cache"');
    expect(nginx).not.toMatch(/location[^{]*sw\.js[^{]*\{[^}]*immutable/);
  });

  it("sends the same security headers from every location", () => {
    const blocks = [...nginx.matchAll(/location [^{]+\{([\s\S]*?)\n {2}\}/g)].map((m) => m[1]);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const h of ["Content-Security-Policy", "X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Permissions-Policy"])
      for (const b of blocks) expect(b, h).toContain(h);
  });

  it("falls back to index.html for app routes and compresses the manifest", () => {
    expect(nginx).toContain("try_files $uri $uri/ /index.html;");
    expect(nginx).toMatch(/gzip_types[^;]*application\/manifest\+json/);
  });

  it("builds the web image from files that exist and copies the docs the Help viewer bundles", () => {
    for (const m of docker.matchAll(/^COPY (?!--from)(.+) \S+$/gm))
      for (const src of m[1].split(/\s+/)) expect(exists(src), `Dockerfile copies ${src}`).toBe(true);
    expect(docker).toMatch(/COPY docs \.\/docs/);
    expect(docker).toContain("ELECTRON_SKIP_BINARY_DOWNLOAD=1");
    expect(docker).toContain("pnpm@" + json("package.json").packageManager.split("@")[1]);
  });
});

describe("desktop app: packaging", () => {
  const desk = json("apps/desktop/package.json");
  const build = desk.build;

  it("has the same version as every other package and the About box", () => {
    const v = desk.version;
    const files = ["package.json", "apps/web/package.json", ...["analysis", "apn", "core", "editor", "ft", "io", "sim"].map((p) => `packages/${p}/package.json`)];
    for (const f of files) expect(json(f).version, f).toBe(v);
    expect(read("packages/editor/src/version.ts")).toContain(`APP_VERSION = "${v}"`);
  });

  it("packs the bundled main and preload scripts and the web build", () => {
    expect(desk.main).toBe("build/main.cjs");
    expect(build.files).toContain("build/**");
    expect(build.extraResources).toEqual([{ from: "web", to: "web", filter: ["**/*"] }]);
    const script = read("apps/desktop/scripts/build.mjs");
    expect(script).toContain('outfile: path.join(root, "build/main.cjs")');
    expect(script).toContain('outfile: path.join(root, "build/preload.cjs")');
    // main.ts looks for the web build where build.mjs --copy-web and electron-builder put it.
    const main = read("apps/desktop/src/main.ts");
    expect(main).toContain('path.join(process.resourcesPath, "web", "index.html")');
  });

  it("has an icon of at least 512 x 512 (macOS needs 512, Linux and Windows scale it down)", () => {
    const [w, h] = pngSize(`apps/desktop/${build.directories.buildResources}/icon.png`);
    expect(w).toBe(h);
    expect(w).toBeGreaterThanOrEqual(512);
    expect(build.icon).toBe("resources/icon.png");
  });

  it("targets Windows, macOS (Intel and Apple silicon) and Linux with what each platform needs", () => {
    expect(build.win.target.map((t: { target: string }) => t.target)).toContain("nsis");
    const mac = build.mac.target.flatMap((t: { target: string; arch: string[] }) => t.arch.map((a) => `${t.target}-${a}`));
    for (const x of ["dmg-x64", "dmg-arm64", "zip-x64", "zip-arm64"]) expect(mac).toContain(x); // zip: auto-update on macOS
    expect(build.linux.target.map((t: { target: string }) => t.target).sort()).toEqual(["AppImage", "deb"]);
    // The deb maintainer field comes from linux.maintainer or the author; the homepage is required.
    expect(build.linux.maintainer || desk.author).toBeTruthy();
    expect(desk.homepage).toMatch(/^https:\/\//);
    expect(build.linux.executableName).toMatch(/^[a-z0-9-]+$/);
  });

  it("names the installers as the release notes list them", () => {
    expect(build.artifactName).toBe("donwinne-${version}-${os}-${arch}.${ext}");
    const wf = read(".github/workflows/desktop-release.yml");
    for (const f of ["-win-x64.exe", "-mac-arm64.dmg", "-mac-x64.dmg", "-linux-x86_64.AppImage", "-linux-amd64.deb"]) expect(wf).toContain(f);
  });

  it("publishes updates to the repository named in the homepage", () => {
    const [, owner, repo] = /github\.com\/([^/]+)\/([^/]+)/.exec(desk.homepage)!;
    expect(build.publish[0]).toMatchObject({ provider: "github", owner, repo });
  });

  it("registers its file type", () => {
    expect(build.fileAssociations[0]).toMatchObject({ ext: "pns.json", role: "Editor" });
  });
});

describe("desktop app: security and IPC", () => {
  const main = read("apps/desktop/src/main.ts");
  const preload = read("apps/desktop/src/preload.ts");
  const ipc = read("apps/desktop/src/ipc.ts");
  const channels = Object.fromEntries([...ipc.matchAll(/^\s+(\w+): "([^"]+)",$/gm)].map((m) => [m[1], m[2]]));

  it("opens windows with context isolation, the sandbox and no Node integration", () => {
    const prefs = /webPreferences: \{([\s\S]*?)\n {4}\}/.exec(main)![1];
    expect(prefs).toMatch(/contextIsolation: true/);
    expect(prefs).toMatch(/nodeIntegration: false/);
    expect(prefs).toMatch(/sandbox: true/);
    expect(prefs).toMatch(/webSecurity: true/);
    expect(main).not.toMatch(/allowRunningInsecureContent: true|enableRemoteModule/);
  });

  it("answers IPC only for its own page and denies device permissions", () => {
    expect(main).toMatch(/if \(!fromApp\(e\)\) throw new Error/);
    expect(main).toMatch(/setPermissionRequestHandler/);
    expect(main).not.toMatch(/ipcMain\.(handle|on)\(IPC\./); // all go through handle()/listen()
  });

  it("uses every IPC channel on both sides, in the right direction", () => {
    expect(Object.keys(channels).length).toBeGreaterThanOrEqual(10);
    const used = (src: string, fn: string) => new Set([...src.matchAll(new RegExp(`${fn}\\(\\s*IPC\\.(\\w+)`, "g"))].map((m) => m[1]));
    const handled = new Set([...used(main, "handle"), ...used(main, "listen")]);
    const fromRenderer = new Set([...used(preload, "ipcRenderer\\.invoke"), ...used(preload, "ipcRenderer\\.send")]);
    const toRenderer = used(preload, "ipcRenderer\\.on");
    for (const c of fromRenderer) expect(handled.has(c), `main handles ${c}`).toBe(true);
    for (const c of handled) expect(fromRenderer.has(c), `preload calls ${c}`).toBe(true);
    for (const c of toRenderer) expect(main, `main sends ${c}`).toMatch(new RegExp(`IPC\\.${c}\\b`));
    for (const c of Object.keys(channels)) expect(fromRenderer.has(c) || toRenderer.has(c), `channel ${c} is used`).toBe(true);
    // Channel names are unique.
    expect(new Set(Object.values(channels)).size).toBe(Object.keys(channels).length);
  });

  it("exposes the bridge through contextBridge only", () => {
    expect(preload).toMatch(/contextBridge\.exposeInMainWorld\("pnsDesktop"/);
    expect(preload).not.toMatch(/window\.\w+\s*=|globalThis\.\w+\s*=/);
  });
});

describe("release workflow", () => {
  const wf = read(".github/workflows/desktop-release.yml");
  const desk = json("apps/desktop/package.json");
  const root = json("package.json");

  it("builds on Linux, Windows and macOS with scripts that exist", () => {
    for (const os of ["ubuntu-latest", "windows-latest", "macos-latest"]) expect(wf).toContain(`os: ${os}`);
    for (const m of wf.matchAll(/target: (\S+)/g)) expect(desk.scripts[m[1]], m[1]).toBeTruthy();
    for (const m of wf.matchAll(/- run: pnpm (\w[\w:]*)$/gm)) if (m[1] !== "install") expect(root.scripts[m[1]], m[1]).toBeTruthy();
  });

  it("uses a Node version the project supports", () => {
    const min = /(\d+)\.(\d+)/.exec(root.engines.node)!;
    for (const m of wf.matchAll(/node-version: (\d+)/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(Number(min[1]));
  });

  it("uploads the update metadata installed copies need", () => {
    for (const f of ["latest*.yml", "experimental*.yml", "*.blockmap", "*.zip"]) expect(wf).toContain(`apps/desktop/release/${f}`);
    // Experimental builds (versions like 0.4.6-experimental.3) write experimental*.yml, the channel the
    // Experimental edition follows; production builds write latest*.yml. The GitHub publisher takes the
    // file name from publish.channel, which release-version.mjs sets; the repository stays on latest.
    expect(desk.build.publish[0].channel).toBe("latest");
    expect(wf).toContain("release-version.mjs set");
    expect(desk.build.generateUpdatesFilesForAllChannels).not.toBe(true);
  });

  it("releases on every push to main, with a version picked by scripts/release-version.mjs", () => {
    expect(wf).toMatch(/on:\r?\n\s+push:\r?\n\s+branches: \[main\]/);
    expect(wf).toMatch(/\n {2}workflow_call:/);
    expect(wf).toContain("node scripts/release-version.mjs next");
    // Reserves the tag before building, and the test and build jobs stamp the version in first.
    expect(wf).toContain('git push origin "$GITHUB_SHA:refs/tags/$tag"');
    expect(wf.match(/node scripts\/release-version\.mjs set "\$\{\{ needs\.version\.outputs\.version \}\}"/g)).toHaveLength(2);
    expect(wf).toContain("tag_name: ${{ needs.version.outputs.tag }}");
    expect(wf).toContain("prerelease: ${{ needs.version.outputs.prerelease == 'true' }}");
    // A failed run gives its version back.
    expect(wf).toMatch(/if: always\(\) && needs\.version\.result == 'success' && needs\.release\.result != 'success'/);
  });
});

describe("experimental release workflow", () => {
  const wf = read(".github/workflows/experimental-release.yml");
  const main = read(".github/workflows/desktop-release.yml");

  it("runs the release jobs on every push to the experimental branch", () => {
    expect(wf).toMatch(/on:\r?\n\s+push:\r?\n\s+branches: \[experimental\]/);
    expect(wf).toContain("uses: ./.github/workflows/desktop-release.yml");
    expect(wf).toContain("secrets: inherit");
    expect(wf).toMatch(/permissions:\r?\n\s+contents: write/);
  });

  it("makes experimental pre-releases, and releases only from main and experimental", () => {
    expect(main).toContain(`[ "$BRANCH" != experimental ]`);
    expect(main).toContain("experimental*.yml");
  });
});

describe("choosing the edition at install time", () => {
  const desk = json("apps/desktop/package.json");
  const nsh = read("apps/desktop/resources/installer.nsh");
  const updater = read("apps/desktop/src/updater.ts");

  it("the Windows installer has an edition page and writes the answer next to the app", () => {
    expect(desk.build.nsis.oneClick).toBe(false); // pages are only shown by the assisted installer
    expect(desk.build.nsis.include).toBe("resources/installer.nsh");
    expect(nsh).toContain("!macro customPageAfterChangeDir");
    expect(nsh).toMatch(/Page custom editionPageShow editionPageLeave/);
    expect(nsh).toMatch(/\$\{if\} \$\{isUpdated\}\s+Abort/); // updates keep the edition
    expect(nsh).toContain('FileOpen $0 "$INSTDIR\\edition.txt" w');
    expect(nsh).toContain("!ifndef BUILD_UNINSTALLER");
  });

  it("the app takes the installer's answer over once, and asks on a first start without one", () => {
    expect(updater).toContain('path.join(path.dirname(process.execPath), "edition.txt")');
    expect(updater).toMatch(/installerChoice === stamp\) return/);
    expect(updater).toMatch(/editionToAsk\(\): boolean \{\s+return app\.isPackaged && !screenshotMode && settings\.edition === undefined/);
    expect(read("apps/desktop/src/ipc.ts")).toContain('getEdition: "pns:get-edition"');
    expect(read("packages/editor/src/App.tsx")).toContain('useStore.setState({ dialog: "edition" })');
  });
});
