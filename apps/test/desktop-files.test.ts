// How the desktop app treats files: which ones it opens, how it replaces them, and what counts as its own page.
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isModelPath, isOwnFile, modelPaths, readText, replaceFile } from "../desktop/src/files";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "files-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("files of the desktop app", () => {
  it("finds the models among the arguments of a start", () => {
    const paths = modelPaths(["/usr/bin/donwinne", "--inspect=1.pnml", "a.pns.json", "models/d.spped", join(folder, "b c.pnml"), "models", "x.txt"], folder);
    expect(paths).toEqual([join(folder, "a.pns.json"), join(folder, "models/d.spped"), join(folder, "b c.pnml")]);
    expect(isModelPath("X.PNML")).toBe(true);
    expect(isModelPath("notes.docx")).toBe(false);
  });

  it("reads files in the encoding they name", async () => {
    const file = join(folder, "old.pnml");
    writeFileSync(file, Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>Größe</a>', "latin1"));
    expect(await readText(file)).toContain("Größe");
    writeFileSync(file, Buffer.from("\uFEFF<a>Größe</a>", "utf16le"));
    expect(await readText(file)).toBe("<a>Größe</a>");
  });

  it("replaces a file as a whole and keeps its rights", async () => {
    const file = join(folder, "a.pns.json");
    writeFileSync(file, "old, and longer than the new one");
    chmodSync(file, 0o640);
    await replaceFile(file, "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o640);
    await replaceFile(join(folder, "b.png"), new Uint8Array([1, 2, 3]));
    expect([...readFileSync(join(folder, "b.png"))]).toEqual([1, 2, 3]);
    expect(readdirSync(folder).sort()).toEqual(["a.pns.json", "b.png"]);
  });

  it.runIf(process.platform !== "win32")("writes to the file behind a link", async () => {
    writeFileSync(join(folder, "real.pnml"), "old");
    symlinkSync("real.pnml", join(folder, "link.pnml"));
    await replaceFile(join(folder, "link.pnml"), "new");
    expect(lstatSync(join(folder, "link.pnml")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(folder, "real.pnml"), "utf8")).toBe("new");
  });

  it("leaves the old file alone when the new one cannot be written", async () => {
    const file = join(folder, "a.pns.json");
    writeFileSync(file, "old");
    // Anything that is neither text nor bytes makes writing fail halfway.
    await expect(replaceFile(file, { broken: true } as unknown as string)).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["a.pns.json"]);
    await expect(replaceFile(join(folder, "missing", "a.pnml"), "x")).rejects.toThrow();
    expect(existsSync(join(folder, "missing"))).toBe(false);
  });

  it("takes only its own folder for its own page", () => {
    const page = join(folder, "app", "index.html");
    const own = (address: string) => isOwnFile(address, page);
    expect(own(pathToFileURL(page).href)).toBe(true);
    expect(own(`${pathToFileURL(page).href}#docs/faq`)).toBe(true);
    expect(own(pathToFileURL(join(folder, "app", "assets", "x.js")).href)).toBe(true);
    expect(own(pathToFileURL(join(folder, "application", "index.html")).href)).toBe(false);
    expect(own(pathToFileURL(join(folder, "secret.txt")).href)).toBe(false);
    expect(own(`${pathToFileURL(join(folder, "app")).href}/%2e%2e/secret.txt`)).toBe(false);
    expect(own(pathToFileURL(page).href.replace("file:///", "file://server/"))).toBe(false);
    expect(own("https://example.org/index.html")).toBe(false);
    expect(own("not an address")).toBe(false);
  });
});
