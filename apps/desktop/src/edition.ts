// The edition chosen under Help > Edition (Production or Experimental). It only decides which features
// the menus show; every edition is the same build and gets the same updates. The page sends the choice
// (pns:set-edition) and it is kept in edition.json in the app's data folder, so the native menu matches
// from the start. A new install starts in Production.
import { app } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Edition = "production" | "experimental";

let current: Edition | null = null;

function file(): string {
  return path.join(app.getPath("userData"), "edition.json");
}

export function edition(): Edition {
  if (current) return current;
  try {
    const raw = JSON.parse(readFileSync(file(), "utf8")) as { edition?: unknown };
    current = raw.edition === "experimental" ? "experimental" : "production";
  } catch {
    current = "production"; // first start, or unreadable
  }
  return current;
}

/** Remember the edition; true when it changed (the menu is then rebuilt). */
export function setEdition(next: Edition): boolean {
  if (edition() === next) return false;
  current = next;
  try {
    writeFileSync(file(), JSON.stringify({ edition: next }, null, 2), "utf8");
  } catch (err) {
    console.error("Could not save the edition", err);
  }
  return true;
}
