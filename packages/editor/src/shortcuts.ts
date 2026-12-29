// The keys that work together with Ctrl or Cmd. The page handles all of them, in the browser and in the
// desktop app: the app's menu names the same keys, but gets only those that the page leaves alone.

import { MenuCommand } from "./platform";

const CTRL_KEYS: Record<string, MenuCommand> = {
  n: "new",
  o: "open",
  p: "print",
  y: "redo",
  a: "select-all",
  d: "duplicate",
  f: "find",
  g: "group",
  l: "layout",
  "=": "zoom-in",
  "+": "zoom-in",
  "-": "zoom-out",
  "0": "zoom-fit",
};

/** The command of a key (in lower case) pressed with Ctrl or Cmd. */
export function commandOf(key: string, shift: boolean): MenuCommand | undefined {
  if (key === "s") return shift ? "save-as" : "save";
  if (key === "z") return shift ? "redo" : "undo";
  return CTRL_KEYS[key];
}
