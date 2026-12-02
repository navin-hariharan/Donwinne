// Smoke test of the built apps, as users get them (`pnpm test:deploy`).
//
// Web/PWA: builds apps/web, serves dist under a sub-path (as on GitHub Pages or behind a proxy)
// with the cache headers of docker/nginx.conf, and checks in headless Chromium that
//   - the editor renders with no console errors or failed requests,
//   - the manifest parses and its icons load,
//   - the service worker activates, owns the page, and has cached exactly the files of the build,
//   - the app reloads and renders with the network switched off.
//
// Desktop: bundles apps/desktop and checks that the sandboxed preload requires only "electron"
// (a sandboxed preload cannot load other modules) and that main resolves the web build where
// electron-builder puts it. If the Electron binary is installed, it also starts the app in its
// --screenshot mode (under xvfb-run on Linux without a display) and checks the picture.
//
// Options: --skip-build reuses apps/web/dist and apps/desktop/build.
import { spawnSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "apps/web/dist");
const BASE = "/donwinne/";
const require = createRequire(import.meta.url);
let failures = 0;
const ok = (msg) => console.log(`  ok   ${msg}`);
const fail = (msg) => {
  failures++;
  console.log(`  FAIL ${msg}`);
};
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited with ${r.status}`);
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".map": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2" };

/** A static server for dist under BASE, with nginx.conf's caching and the SPA fallback. */
function serve() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (!url.pathname.startsWith(BASE)) {
      res.writeHead(404).end();
      return;
    }
    let rel = decodeURIComponent(url.pathname.slice(BASE.length)) || "index.html";
    let file = path.join(DIST, rel);
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
      rel = "index.html";
      file = path.join(DIST, rel);
    }
    const headers = { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" };
    headers["Cache-Control"] = rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, headers).end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function web() {
  console.log("\nWeb app (PWA)");
  const { chromium } = require("playwright");
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const appUrl = origin + BASE;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ serviceWorkers: "allow" });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("requestfailed", (r) => errors.push(`request failed: ${r.url()}`));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));

    await page.goto(appUrl, { waitUntil: "load" });
    await page.waitForFunction(() => (document.getElementById("root")?.childElementCount ?? 0) > 0, null, { timeout: 30000 });
    const text = await page.locator("#root").innerText();
    check(text.trim().length > 50, `the editor renders under ${BASE} (${text.trim().length} characters of UI text)`);

    // Manifest and icons.
    const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
    const manifestUrl = new URL(manifestHref, appUrl).href;
    const manifest = await (await page.request.get(manifestUrl)).json();
    check(new URL(manifest.start_url, manifestUrl).href === appUrl, `manifest start_url resolves to the app (${manifest.start_url})`);
    check(new URL(manifest.scope, manifestUrl).href === appUrl, "manifest scope is the app's folder");
    for (const icon of manifest.icons) {
      const r = await page.request.get(new URL(icon.src, manifestUrl).href);
      check(r.ok() && (r.headers()["content-type"] ?? "").startsWith("image/"), `icon ${icon.src} loads`);
    }

    // Service worker: activates, controls the page after a reload, caches the whole build.
    const sw = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      const w = reg.active;
      if (w && w.state !== "activated") await new Promise((r) => w.addEventListener("statechange", () => w.state === "activated" && r()));
      return { scope: reg.scope, state: reg.active?.state };
    });
    check(sw.scope === appUrl && sw.state === "activated", `the service worker is active for ${sw.scope}`);
    await page.reload({ waitUntil: "load" });
    check(await page.evaluate(() => !!navigator.serviceWorker.controller), "the service worker controls the page after a reload");

    const swSource = readFileSync(path.join(DIST, "sw.js"), "utf8");
    const precache = JSON.parse(/const PRECACHE = (\[.*?\]);/s.exec(swSource)?.[1] ?? "null");
    check(Array.isArray(precache) && !swSource.includes("__SW_"), "the build filled in the service worker's version and file list");
    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      const urls = [];
      for (const k of keys) for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
      return { keys, urls };
    });
    check(cached.keys.length === 1 && cached.keys[0].startsWith("donwinne-"), `one cache, ${cached.keys[0]}`);
    const want = new Set((precache ?? []).map((p) => new URL(p, appUrl).href));
    const have = new Set(cached.urls);
    const missing = [...want].filter((u) => !have.has(u));
    check(want.size > 0 && missing.length === 0, `all ${want.size} files of the build are cached for offline use${missing.length ? `; missing ${missing.slice(0, 3).join(", ")}` : ""}`);
    check(precache.includes("index.html") && precache.includes("manifest.webmanifest") && precache.some((p) => p.startsWith("assets/") && p.endsWith(".js")), "the cached files include the page, the manifest and the scripts");
    check(!precache.some((p) => p.endsWith(".map") || p.endsWith(".gif") || p === "sw.js"), "source maps, GIF animations and sw.js itself are not precached");

    // Offline.
    await context.setOffline(true);
    const before = errors.length;
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => (document.getElementById("root")?.childElementCount ?? 0) > 0, null, { timeout: 30000 });
    const offlineText = await page.locator("#root").innerText();
    check(offlineText.trim().length > 50, "the app reloads and renders with the network off");
    const deep = await context.newPage();
    await deep.goto(appUrl + "some/app/route", { waitUntil: "load" }).catch(() => {});
    check(await deep.evaluate(() => (document.getElementById("root")?.childElementCount ?? 0) > 0 || document.title === "Donwinne"), "an app route opens offline from the cached page");
    await deep.close();
    const offlineErrors = errors.slice(before).filter((e) => !/favicon|\.gif/.test(e));
    check(offlineErrors.length === 0, `no errors offline${offlineErrors.length ? `: ${offlineErrors.slice(0, 3).join(" | ")}` : ""}`);
    await context.setOffline(false);
    check(errors.length === 0, `no console errors or failed requests${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
  } finally {
    await browser.close();
    server.close();
  }
}

async function desktop() {
  console.log("\nDesktop app (Electron)");
  const build = path.join(ROOT, "apps/desktop/build");
  const preload = readFileSync(path.join(build, "preload.cjs"), "utf8");
  const required = [...new Set([...preload.matchAll(/\brequire\(["']([^"']+)["']\)/g)].map((m) => m[1]))];
  check(required.length === 1 && required[0] === "electron", `the sandboxed preload requires only "electron" (${required.join(", ")})`);
  const main = readFileSync(path.join(build, "main.cjs"), "utf8");
  const mainRequired = [...new Set([...main.matchAll(/\brequire\(["']([^"']+)["']\)/g)].map((m) => m[1]))];
  const builtins = new Set(require("node:module").builtinModules);
  const foreign = mainRequired.filter((m) => m !== "electron" && !builtins.has(m.replace(/^node:/, "")));
  check(foreign.length === 0, `the main bundle needs no packages at run time${foreign.length ? ` (it requires ${foreign.join(", ")})` : ""}`);
  check(main.includes("resourcesPath") && main.includes('"web"'), "main loads the web build from the app's resources");

  let electron = null;
  try {
    const dir = path.dirname(require.resolve("electron/package.json", { paths: [path.join(ROOT, "apps/desktop")] }));
    const exe = path.join(dir, "dist", process.platform === "win32" ? "electron.exe" : process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron");
    if (existsSync(exe)) electron = exe;
  } catch {}
  if (!electron) {
    console.log("  skip starting the app: the Electron binary is not installed (pnpm install without ELECTRON_SKIP_BINARY_DOWNLOAD installs it)");
    return;
  }
  const out = path.join(mkdtempSync(path.join(tmpdir(), "donwinne-")), "shot.png");
  const args = [electron, "--no-sandbox", path.join(ROOT, "apps/desktop"), `--screenshot=${out}`];
  const headless = process.platform === "linux" && !process.env.DISPLAY;
  const [cmd, ...rest] = headless ? ["xvfb-run", "-a", ...args] : args;
  const code = await new Promise((resolve) => {
    const child = spawn(cmd, rest, { cwd: ROOT, stdio: "inherit" });
    const timer = setTimeout(() => child.kill(), 120000);
    child.on("exit", (c) => (clearTimeout(timer), resolve(c)));
    child.on("error", () => (clearTimeout(timer), resolve(-1)));
  });
  check(code === 0 && existsSync(out) && statSync(out).size > 10000, `the app starts and draws its window (${existsSync(out) ? statSync(out).size : 0} bytes of screenshot)`);
}

if (!process.argv.includes("--skip-build")) {
  run("pnpm", ["--filter", "@pns/web", "build"]);
  run("pnpm", ["--filter", "@pns/desktop", "build"]);
}
await web();
await desktop();
console.log(failures ? `\n${failures} check(s) failed` : "\nAll deployment checks passed");
process.exit(failures ? 1 : 0);
