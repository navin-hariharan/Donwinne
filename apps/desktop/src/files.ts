// Files and paths for the main process. Nothing here needs Electron.

import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decodeText } from "../../../packages/io/src/decode";

/** The extension of our own files. */
const MODEL_EXT = ".pns.json";
/** Snoopy, PNML, ANDL and fault tree files open too; the editor works out the format. */
const OTHER_EXTS = [".pn", ".spped", ".xpn", ".spept", ".colpn", ".tpn", ".sptpt", ".spn", ".spstochpn", ".cpn", ".spcontped", ".hpn", ".sphybrid", ".colspn", ".colstochpn", ".colcpn", ".colcontped", ".colhpn", ".colhybpn", ".fspn", ".fuzzyspstochpn", ".fcpn", ".fspcontped", ".fhpn", ".fsphybrid", ".colfspn", ".colfstochpn", ".colfcpn", ".colcontfped", ".colfhpn", ".mpn", ".spmnet", ".spm", ".spfreen", ".spft", ".ft", ".speft", ".xft", ".colxpn", ".colextpn", ".pnml", ".andl", ".candl"];

export function isModelPath(p: string): boolean {
  const l = p.toLowerCase();
  return [MODEL_EXT, ...OTHER_EXTS].some((e) => l.endsWith(e));
}

/** The models among the arguments of a start of the app in the folder `cwd`. */
export function modelPaths(args: string[], cwd: string): string[] {
  return args.filter((a) => !a.startsWith("-") && isModelPath(a)).map((a) => path.resolve(cwd, a));
}

/** Read a model file as text, in the encoding it is written in. */
export async function readText(file: string): Promise<string> {
  return decodeText(await fs.readFile(file));
}

/** Errors of folders that let a file be changed, but not be replaced by another one. */
const NOT_REPLACEABLE = new Set(["EACCES", "EPERM", "EBUSY", "EXDEV", "EEXIST", "ENOTSUP", "EINVAL"]);

/**
 * Write a file next to its old version and then put it in its place. If the disk is full or the
 * computer stops on the way, the old version is still there.
 */
export async function replaceFile(file: string, data: string | Uint8Array): Promise<void> {
  // Behind a link it is the file that changes, not the link.
  const target = await fs.realpath(file).catch(() => file);
  const draft = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.tmp`);
  try {
    const mode = await fs.stat(target).then((s) => s.mode, () => undefined);
    await fs.writeFile(draft, data, { mode, flush: true });
    await fs.rename(draft, target);
  } catch (err) {
    await fs.rm(draft, { force: true }).catch(() => undefined);
    if (!NOT_REPLACEABLE.has((err as NodeJS.ErrnoException).code ?? "")) throw err;
    await fs.writeFile(target, data);
  }
}

/** Whether an address belongs to the app: a file on this computer in the folder of its page. */
export function isOwnFile(address: string, page: string): boolean {
  try {
    const url = new URL(address);
    if (url.protocol !== "file:" || url.host !== pathToFileURL(page).host) return false;
    const inside = path.relative(path.dirname(page), fileURLToPath(url));
    return inside !== ".." && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside);
  } catch {
    return false;
  }
}
